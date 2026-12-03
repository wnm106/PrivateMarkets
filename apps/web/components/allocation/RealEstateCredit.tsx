'use client';

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { attrBind, type AttrBind } from '@/components/detail/InspectValue';
import { Bound as BoundValue, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTabs, type TabPayload } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  formatMetric, label, LINE_PARTS, lineAmount, linesFor, periodFigures, shownPeriods, statementComparison, statementLine, totalChecks, variance,
  type CovenantStatus, type LineKind, type PeriodFigures, type ReBook, type ReLease, type RePeriod, type ReProperty, type StatementLine,
} from '@/lib/re-credit';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { loadReBook, reTabs, reView, RE_PANEL_KEYS, RE_TAB_INFO, type ReTabKey, type ReView } from '@/lib/deal-tabs/re-credit';

export { RE_PANEL_KEYS, RE_TAB_INFO, type ReTabKey };

/** A bound value; numbers and blanks go to the sources panel as text. */
function Bound({ bind, value, children }: { bind: AttrBind | null; value?: string | number | null; children: ReactNode }) {
  return <BoundValue bind={bind} value={value == null ? undefined : String(value)}>{children}</BoundValue>;
}

const LISTED = 12;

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
/** Dollars per square foot to the cent, per unit to the dollar. */
function usd2(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return abs < 1000 ? `${sign}$${abs.toFixed(2)}` : `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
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
    const result = await loadReBook(pageRun(request.signal), { dealId, asOfDate, knowledgeDate });
    if (!request.current(result) || 'aborted' in result) return;
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setBook(result.value);
  }, [latest, asOfDate, knowledgeDate, dealId]);

  useEffect(() => { void load(); }, [load]);

  const view = useMemo(() => (book ? reView(book, asOf) : null), [book, asOf]);

  // The same story the assistant reads off the page (lib/deal-tabs/re-credit.ts).
  usePublishTabs(useMemo(() => reTabs(view, asOf, shown) as Record<string, TabPayload>, [shown, view, asOf]));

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

type View = ReView;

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

const fmtLine = (kind: LineKind, value: number | null) => (kind === 'usd' ? usd(value) : kind === 'x' ? times(value) : pct(value));
const ROW_TONE: Record<StatementLine['tone'], string> = { item: '', sub: 'sub', total: 'total', ratio: 'net', memo: 'ratio' };
const REPORTED_CODE: Record<string, { code: string; name: string }> = {
  opex: { code: 'RE_OPERATING_EXPENSES', name: 'Operating Expenses (Reported Total)' },
  reserves: { code: 'RE_CAPITAL_RESERVES', name: 'Reserves and Leasing Costs (Reported Total)' },
  debtService: { code: 'RE_DEBT_SERVICE', name: 'Debt Service (Reported Total)' },
};

function periodTitle(period: RePeriod): string {
  if (period.basis === 'ACTUAL' && period.months < 12) return `YTD ${shortDay(period.end)}, ${period.months} months`;
  return `${label('basis', period.basis)}, ${shortDay(period.end)}`;
}

/** A choice kept in the address (?param=), so a reload or a shared link opens it. */
function useUrlChoice(param: string, fallback: string): [string, (next: string) => void] {
  const pathname = usePathname();
  const search = useSearchParams();
  const [value, setValue] = useState(search.get(param) || fallback);
  const choose = useCallback((next: string) => {
    setValue(next);
    const params = new URLSearchParams(window.location.search);
    if (next === fallback) params.delete(param); else params.set(param, next);
    const query = params.toString();
    // History API, as the deal page keeps its tab: no server render for a change of view.
    window.history.replaceState(window.history.state, '', query ? `${pathname}?${query}` : pathname);
  }, [param, fallback, pathname]);
  return [value, choose];
}

/** The value a stored line holds, unsigned, for its sources panel. */
function storedOf(period: RePeriod, line: StatementLine): number | null {
  if (line.key === 'occupancy') return period.occupancy;
  return line.code ? period.lines[line.code] ?? (line.key === 'gpr' ? period.gpr : line.key === 'vacancy' ? period.vacancy : line.key === 'other' ? period.other : null) : null;
}

/** How a worked-out line, or a line of a budget scaled to the year to date, is worked out. */
function lineHow(property: ReProperty, figures: PeriodFigures, line: StatementLine, scaledFrom: RePeriod | null): Derivation {
  const { period } = figures;
  const value = fmtLine(line.kind, lineAmount(figures, line.key));
  const title = `${line.name}, ${scaledFrom ? `budget to ${shortDay(period.end)}` : periodTitle(period)}`;
  if (scaledFrom && line.code) {
    return {
      title,
      value,
      formula: `The ${scaledFrom.end.slice(0, 4)} budget scaled to the ${period.months} months of the year to date.`,
      rows: [
        { label: `Budget, ${scaledFrom.months} months`, value: fmtLine(line.kind, lineAmount(periodFigures(scaledFrom, property.allocatedLoan), line.key)), bind: periodBind(property, scaledFrom, line.code, line.name) },
        { label: 'Months to date', value: `${period.months} of ${scaledFrom.months}` },
      ],
    };
  }
  const reported = REPORTED_CODE[line.key];
  const parts = (LINE_PARTS[line.key] || [])
    .map((key) => statementLine(key))
    .filter((part): part is StatementLine => part != null && lineAmount(figures, part.key) != null && (!part.code || storedOf(period, part) != null));
  const bindFor = (part: StatementLine) => (part.code && !scaledFrom ? periodBind(property, period, part.code, part.name) : null);
  const rows: Derivation['rows'] = parts.map((part) => ({ label: part.name, value: fmtLine(part.kind, lineAmount(figures, part.key)), bind: bindFor(part) }));
  let formula = line.how || '';
  if (reported) {
    const stored = line.key === 'opex' ? period.reported.opex : line.key === 'reserves' ? period.reported.reserves : period.reported.debtService;
    const lined = parts.some((part) => part.code);
    if (!lined) {
      rows.splice(0, rows.length, { label: 'Reported total', value: usd(stored), bind: scaledFrom ? null : periodBind(property, period, reported.code, reported.name) });
      formula = 'This statement has no lines for this total, so the reported total is used.';
    } else if (stored != null) {
      const check = totalChecks(period).find((item) => item.key === line.key);
      rows.push({ label: 'Reported total', value: usd(stored), bind: scaledFrom ? null : periodBind(property, period, reported.code, reported.name) });
      if (check) formula += ` The reported total differs from the lines by ${usd(check.reported - check.lines)}; the lines are used.`;
    }
  }
  if (line.key === 'debtYield' || line.key === 'debtYieldNcf') {
    rows.push({ label: 'Allocated loan', value: usd(property.allocatedLoan), bind: propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount') });
    if (period.months < 12) rows.push({ label: 'Annualized', value: `× 12 / ${period.months}` });
  }
  return { title, value, formula, rows };
}

/** One statement cell: a stored line opens its sources, a worked-out one how it is worked out. */
function LineCell({ property, figures, line, scaledFrom = null }: { property: ReProperty; figures: PeriodFigures; line: StatementLine; scaledFrom?: RePeriod | null }) {
  const value = lineAmount(figures, line.key);
  const shown = fmtLine(line.kind, value);
  if (line.code && !scaledFrom) {
    return <Bound bind={periodBind(property, figures.period, line.code, line.name)} value={storedOf(figures.period, line)}>{shown}</Bound>;
  }
  if (value == null) return <>—</>;
  return <Derived name={line.name} how={() => lineHow(property, figures, line, scaledFrom)}>{shown}</Derived>;
}

function VarianceCells({ line, actual, against, actualName, againstName }: { line: StatementLine; actual: PeriodFigures; against: PeriodFigures; actualName: string; againstName: string }) {
  const actualValue = lineAmount(actual, line.key);
  const againstValue = lineAmount(against, line.key);
  const result = variance(line, actualValue, againstValue);
  const tone = result.favorable === false ? ' re-unfav' : '';
  const signed = (text: string, amount: number | null) => (amount != null && amount > 0 ? `+${text}` : text);
  const amountText = result.amount == null ? '—' : line.kind === 'pct' ? signed(`${result.amount.toFixed(1)} pts`, result.amount) : signed(fmtLine(line.kind, result.amount), result.amount);
  const how = (): Derivation => ({
    title: `${line.name}: ${actualName} against ${againstName}`,
    value: amountText,
    formula: `${actualName} less ${againstName.toLowerCase()}. ${line.better === 'higher' ? 'Higher is better' : 'Lower is better'} for this line${result.pct != null ? `; the percent is over the ${againstName.toLowerCase()} amount` : ''}.`,
    rows: [{ label: actualName, value: fmtLine(line.kind, actualValue) }, { label: againstName, value: fmtLine(line.kind, againstValue) }],
  });
  return (
    <>
      <td className={`num${tone}`}>{result.amount == null ? '—' : <Derived name={`${line.name} variance`} how={how}>{amountText}</Derived>}</td>
      <td className={`num${tone}`}>{result.pct == null ? '—' : <Derived name={`${line.name} variance %`} how={how}>{signed(pct(result.pct), result.pct)}</Derived>}</td>
    </>
  );
}

function StatementRows({ lines, colSpan, render }: { lines: StatementLine[]; colSpan: number; render: (line: StatementLine) => ReactNode }) {
  return (
    <>
      {lines.map((line, index) => (
        <Fragment key={line.key}>
          {(index === 0 || lines[index - 1].group !== line.group) && (
            <tr className="band"><td colSpan={colSpan}>{line.group}</td></tr>
          )}
          <tr className={ROW_TONE[line.tone]}>
            <td>{line.name}</td>
            {render(line)}
          </tr>
        </Fragment>
      ))}
    </>
  );
}

function PeriodHead({ property, period, note }: { property: ReProperty; period: RePeriod; note?: string }) {
  return (
    <th className={`num${period.basis === 'ACTUAL' ? ' actual' : ''}`}>
      <Bound bind={periodBind(property, period, 'RE_PERIOD_END', 'Period End')} value={period.end}>{shortDay(period.end)}</Bound>
      <span>
        <Bound bind={periodBind(property, period, 'RE_PERIOD_BASIS', 'Basis')} value={period.basis}>{period.basis === 'ACTUAL' && period.months < 12 ? 'Actual YTD' : label('basis', period.basis)}</Bound>
        {period.months < 12 ? <>, <Bound bind={periodBind(property, period, 'RE_PERIOD_MONTHS', 'Months Covered')} value={period.months}>{period.months} months</Bound></> : null}
        {note ? ` ${note}` : ''}
      </span>
    </th>
  );
}

function AgainstUnderwriting({ property, asOf }: { property: ReProperty; asOf: string }) {
  const compared = statementComparison(property, asOf);
  const { latest, underwritten, ytd, budgetToDate, budget, per } = compared;
  if (!latest) return <Empty>No trailing-twelve-month actual statement on or before {shortDay(asOf)}. Choose Trend to see the {underwritten ? label('basis', underwritten.period.basis).toLowerCase() : 'forward'} year.</Empty>;
  const lines = linesFor([latest, underwritten, ytd, budgetToDate].filter((figures): figures is PeriodFigures => figures != null).map((figures) => figures.period));
  const perLabel = per.by === 'unit' ? 'Per unit' : 'Per sq ft';
  const perBind = per.by === 'unit' ? propertyBind(property, 'RE_UNITS', 'Units / Keys') : propertyBind(property, 'RE_RENTABLE_SF', 'Rentable Square Feet');
  const colSpan = 4 + (underwritten ? 3 : 0) + (ytd ? 1 : 0) + (ytd && budgetToDate ? 3 : 0);
  const checks = totalChecks(latest.period);
  return (
    <>
      <div className="da-gridwrap re-frame">
        <table className="da-grid da-roll re-stmt">
          <thead>
            <tr>
              <th>Line</th>
              <PeriodHead property={property} period={latest.period} />
              <th className="num">{perLabel}<span>{count(per.count)} {per.by === 'unit' ? 'units' : 'sq ft'}</span></th>
              <th className="num">% of EGI<span>Latest T12</span></th>
              {underwritten && <PeriodHead property={property} period={underwritten.period} />}
              {underwritten && <th className="num">vs {label('basis', underwritten.period.basis).toLowerCase()}<span>Latest less it</span></th>}
              {underwritten && <th className="num">%<span>Of {label('basis', underwritten.period.basis).toLowerCase()}</span></th>}
              {ytd && <PeriodHead property={property} period={ytd.period} />}
              {ytd && budgetToDate && budget && <th className="num">Budget to date<span><Bound bind={periodBind(property, budget, 'RE_PERIOD_END', 'Period End')} value={budget.end}>{budget.end.slice(0, 4)}</Bound> budget, {ytd.period.months} months</span></th>}
              {ytd && budgetToDate && <th className="num">vs budget<span>YTD less it</span></th>}
              {ytd && budgetToDate && <th className="num">%<span>Of budget</span></th>}
            </tr>
          </thead>
          <tbody>
            <StatementRows
              lines={lines}
              colSpan={colSpan}
              render={(line) => {
                const value = lineAmount(latest, line.key);
                const perValue = line.kind === 'usd' && value != null && per.count ? value / per.count : null;
                const egiShare = line.kind === 'usd' && value != null && latest.egi ? (value / latest.egi) * 100 : null;
                return (
                  <>
                    <td className="num"><LineCell property={property} figures={latest} line={line} /></td>
                    <td className="num">
                      {perValue == null ? '—' : (
                        <Derived name={`${line.name} ${perLabel.toLowerCase()}`} how={() => ({ title: `${line.name}, ${perLabel.toLowerCase()}`, value: usd2(perValue), formula: `The latest twelve months divided by the property's ${per.by === 'unit' ? 'units' : 'rentable square feet'}.`, rows: [{ label: line.name, value: usd(value) }, { label: per.by === 'unit' ? 'Units' : 'Rentable square feet', value: count(per.count), bind: perBind }] })}>{usd2(perValue)}</Derived>
                      )}
                    </td>
                    <td className="num">
                      {egiShare == null ? '—' : (
                        <Derived name={`${line.name} % of EGI`} how={() => ({ title: `${line.name}, % of EGI`, value: pct(egiShare), formula: 'The line divided by effective gross income, latest twelve months.', rows: [{ label: line.name, value: usd(value) }, { label: 'Effective gross income', value: usd(latest.egi) }] })}>{pct(egiShare)}</Derived>
                      )}
                    </td>
                    {underwritten && <td className="num"><LineCell property={property} figures={underwritten} line={line} /></td>}
                    {underwritten && <VarianceCells line={line} actual={latest} against={underwritten} actualName="Latest T12" againstName={label('basis', underwritten.period.basis)} />}
                    {ytd && <td className="num"><LineCell property={property} figures={ytd} line={line} /></td>}
                    {ytd && budgetToDate && <td className="num"><LineCell property={property} figures={budgetToDate} line={line} scaledFrom={budget} /></td>}
                    {ytd && budgetToDate && <VarianceCells line={line} actual={ytd} against={budgetToDate} actualName="Year to date" againstName="Budget to date" />}
                  </>
                );
              }}
            />
          </tbody>
        </table>
      </div>
      {checks.length > 0 && (
        <p className="re-check" role="note">
          {checks.map((check) => `${check.name}: the lines add up to ${usd(check.lines)}, the reported total is ${usd(check.reported)}. The lines are used.`).join(' ')}
        </p>
      )}
    </>
  );
}

function Trend({ property, asOf }: { property: ReProperty; asOf: string }) {
  const periods = shownPeriods(property, asOf);
  if (!periods.length) return <Empty>No operating statements on or before {shortDay(asOf)}.</Empty>;
  const columns = periods.map((period) => periodFigures(period, property.allocatedLoan));
  const lines = linesFor(periods);
  return (
    <div className="da-gridwrap re-frame">
      <table className="da-grid da-roll re-stmt">
        <thead>
          <tr>
            <th>Twelve months to</th>
            {columns.map((figures) => <PeriodHead key={figures.period.id} property={property} period={figures.period} />)}
          </tr>
        </thead>
        <tbody>
          <StatementRows
            lines={lines}
            colSpan={columns.length + 1}
            render={(line) => columns.map((figures) => (
              <td key={figures.period.id} className="num"><LineCell property={property} figures={figures} line={line} /></td>
            ))}
          />
        </tbody>
      </table>
    </div>
  );
}

function FinancialsTab({ view, asOf }: { view: View; asOf: string }) {
  const { rollup, book } = view;
  const first = book.properties[0]?.id || '';
  const [pickedId, pick] = useUrlChoice('property', first);
  const [shownAs, showAs] = useUrlChoice('statement', 'underwriting');
  const property = book.properties.find((item) => item.id === pickedId) || book.properties[0];
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Property financials</h2>
          <p>The deal figures add each property&apos;s latest trailing-twelve-month statement on or before {shortDay(asOf)}{rollup.basis && rollup.basis !== 'ACTUAL' ? `; a property with no actuals uses its ${label('basis', rollup.basis).toLowerCase()} year` : ''}.</p>
        </div>
        <div className="da-ribbon re-ribbon">
          <div className="da-facts six">
            <Fact title="NOI"><Derived name="Deal NOI" how={() => sumHow('Deal NOI', usd(rollup.noi), 'Net operating income from each property\'s latest actual statement, added up.', testedRows(view, 'noi'))}>{usd(rollup.noi)}</Derived></Fact>
            <Fact title="Net cash flow"><Derived name="Deal net cash flow" how={() => sumHow('Deal net cash flow', usd(rollup.ncf), 'Net cash flow from each property\'s latest actual statement, added up.', testedRows(view, 'ncf'))}>{usd(rollup.ncf)}</Derived></Fact>
            <Fact title="Debt service"><Derived name="Deal debt service" how={() => sumHow('Deal debt service', usd(rollup.debtService), 'Twelve months of debt service on each property\'s statement, added up.', testedRows(view, 'debtService'))}>{usd(rollup.debtService)}</Derived></Fact>
            <Fact
              title="DSCR on NCF"
              sub={<>On NOI <Derived name="Deal DSCR on NOI" how={() => ({ title: 'Deal DSCR on NOI', value: times(rollup.dscrNoi), formula: 'Net operating income divided by debt service, both added up across the properties.', rows: [{ label: 'NOI', value: usd(rollup.noi) }, { label: 'Debt service', value: usd(rollup.debtService) }] })}>{times(rollup.dscrNoi)}</Derived></>}
            >
              <Derived name="Deal DSCR" how={() => ({ title: 'Deal DSCR on NCF', value: times(rollup.dscr), formula: 'Net cash flow divided by debt service, both added up across the properties. This is the DSCR the covenants test.', rows: [{ label: 'Net cash flow', value: usd(rollup.ncf) }, { label: 'Debt service', value: usd(rollup.debtService) }] })}>{times(rollup.dscr)}</Derived>
            </Fact>
            <Fact title="Debt yield"><Derived name="Deal debt yield" how={() => ({ title: 'Deal debt yield', value: pct(rollup.debtYield), formula: 'Net operating income divided by the loan, both added up across the properties.', rows: [{ label: 'NOI', value: usd(rollup.noi) }, { label: 'Loan', value: usd(rollup.loan) }] })}>{pct(rollup.debtYield)}</Derived></Fact>
            <Fact title="Occupancy"><Derived name="Deal occupancy" how={() => sumHow('Deal occupancy', pct(rollup.occupancy), 'Reported occupancy on each property\'s latest statement, weighted by its rentable square feet.', rollup.tested.map((row) => ({ label: row.property.name, sub: `${count(row.property.sf)} sq ft`, value: pct(row.figures.period.occupancy), bind: periodBind(row.property, row.figures.period, 'RE_REPORTED_OCCUPANCY', 'Reported Occupancy') })))}>{pct(rollup.occupancy)}</Derived></Fact>
          </div>
        </div>
      </section>
      {property && (
        <section className="da-sec da-stmt">
          <div className="da-sechead">
            <h2>{property.name}</h2>
            <p>{label('propertyType', property.propertyType)}, {label('businessPlan', property.businessPlan).toLowerCase()}. Allocated loan <Bound bind={propertyBind(property, 'RE_ALLOCATED_LOAN', 'Allocated Loan Amount')} value={property.allocatedLoan}>{usd(property.allocatedLoan)}</Bound>. Deductions from income are negative.</p>
          </div>
          <div className="re-stmt-bar">
            {book.properties.length > 1 && (
              <div className="re-stmt-pick">
                <span>Property</span>
                {book.properties.length <= 6 ? (
                  <span className="da-seg2" role="group" aria-label="Property">
                    {book.properties.map((item) => (
                      <button key={item.id} type="button" aria-pressed={item.id === property.id} onClick={() => pick(item.id)}>{item.name}</button>
                    ))}
                  </span>
                ) : (
                  <select aria-label="Property" value={property.id} onChange={(event) => pick(event.target.value)}>
                    {book.properties.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                )}
              </div>
            )}
            <span className="re-stmt-pick">
              <span>Show</span>
              <span className="da-seg2" role="group" aria-label="Show">
                <button type="button" aria-pressed={shownAs !== 'trend'} onClick={() => showAs('underwriting')}>Against underwriting</button>
                <button type="button" aria-pressed={shownAs === 'trend'} onClick={() => showAs('trend')}>Trend</button>
              </span>
            </span>
          </div>
          {shownAs === 'trend' ? <Trend property={property} asOf={asOf} /> : <AgainstUnderwriting property={property} asOf={asOf} />}
        </section>
      )}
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

