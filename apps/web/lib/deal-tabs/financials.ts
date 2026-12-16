/**
 * The deal's financials tab: its query, load and story, shared by the tab
 * (DealFinancials.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import {
  applyStatementLayout, gridSections, headlineAttributes, linesForSection, mergeStatementLayouts, periodEndValue, periodTypeOf,
  BASIS_FIELD, PLAN_STATEMENT_LINK, projectStatementBook, readStatementAmounts, statementAttributesFromRegister, withForecastQuarters,
  type RegisterAttribute, type RegisterSection, type StatementAttribute, type StatementColumn, type StatementLayout, type StatementPeriod,
} from '@tapestrai/graphql/src/lib/statement-book';
import { type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the Financials tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const FINANCIALS_TAB = {
  label: 'Financials',
  purpose: 'The borrower\'s financial statements by period, latest first: the last twelve months, then each reported period going back, with the borrower\'s forecast on request; our underwritten case; and actuals against the underwritten case by quarter and for the last twelve months.',
};

/** What the statement grid shows: what was reported (with the borrower's forecast when Forecast is on), our underwritten case, or the one against the other. */
export type FinancialsShow = 'reported' | 'underwritten' | 'against';
export const SHOW_LABELS: Array<[FinancialsShow, string]> = [
  ['reported', 'Actual'],
  ['underwritten', 'Underwritten'],
  ['against', 'Against underwriting'],
];
/** The basis of our underwritten case: plan statements of the borrower, kept apart from its reports and its forecast. */
export const UNDERWRITTEN_BASIS = 'UNDERWRITTEN';
export const CASE_DATE_FIELD = 'STATEMENT_CASE_DATE';

export interface Rel {
  childEntityId: string;
  relationshipCode: string;
}

export interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  childRelationships: Rel[];
}

// Only the borrower's statements: the periods linked to it as their issuer, and its plans (budgets, forecasts and our underwritten case).
export const BOOK = `
  query StatementBook($borrowerId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    periods: entities(filter: { domainCode: "STATEMENT_PERIOD", isActive: true, hasChild: { entityId: $borrowerId, relationshipCode: "STATEMENT_ISSUER" } }, pagination: { first: 800 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
    plans: entities(filter: { domainCode: "STATEMENT_PERIOD", isActive: true, hasChild: { entityId: $borrowerId, relationshipCode: "STATEMENT_PLAN_ISSUER" } }, pagination: { first: 400 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
    attributeRegister(domainCode: "STATEMENT_PERIOD") {
      attributeCode
      attributeName
      dataType
      displaySection
      displayGroup
      isVisible
      derivationFormula
      derivationDependencies
      displayFormat
      validationRules
    }
    attributeSections(domainCode: "STATEMENT_PERIOD") {
      sectionName
      displayOrder
    }
    domainTemplates(domainCode: "STATEMENT_PERIOD") {
      id
      templateName
      attributes {
        displayLabel
        displayOrder
        sectionName
        attribute { attributeCode }
      }
    }
  }
`;

// Which template each statement period uses: its own, or the one its issuer chose.
export const TEMPLATES = `
  query StatementTemplates($entityIds: [ID!]!, $asOfDate: Date) {
    effectiveTemplates(entityIds: $entityIds, asOfDate: $asOfDate) {
      entityId
      templateId
    }
  }
`;

export interface TemplateNode {
  id: string;
  templateName: string;
  attributes: Array<{
    displayLabel?: string | null;
    displayOrder?: number | null;
    sectionName?: string | null;
    attribute: { attributeCode: string };
  }>;
}

export function layoutOf(template: TemplateNode): StatementLayout {
  return {
    name: template.templateName,
    lines: template.attributes.map((row) => ({
      code: row.attribute.attributeCode,
      label: row.displayLabel,
      order: row.displayOrder,
      section: row.sectionName,
    })),
  };
}

export function text(raw: unknown): string {
  return attributeText(raw).trim();
}

export function amountOf(raw: unknown): number {
  const value = Number(text(raw).replace(/[$,]/g, ''));
  return Number.isFinite(value) ? value : 0;
}

export function money(value: number | null, blankZero = false): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const scaled = value / 1_000_000;
  if (blankZero && Math.abs(scaled) < 0.05) return '—';
  const body = Math.abs(scaled).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return scaled < 0 ? `(${body})` : body;
}

export function percent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

export function millions(value: number): string {
  const scaled = value / 1_000_000;
  return `$${scaled.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
}

export function longDay(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1)).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

export function shortDay(iso: string): string {
  const [year, month] = iso.slice(0, 10).split('-').map(Number);
  const name = new Date(Date.UTC(year || 1970, (month || 1) - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${name} ${year}`;
}

export function formatAmount(attr: StatementAttribute, value: number | null): string {
  if (attr.role === 'section') return '';
  if (value == null || !Number.isFinite(value)) return '—';
  const signed = value * attr.sign;
  if (attr.displayFormat === 'multiple') return `${signed.toFixed(1)}x`;
  if (attr.displayFormat === 'ratio' || attr.dataType === 'PERCENTAGE') return percent(signed);
  return money(signed, attr.blankZero);
}

/** A figure in full, as a worked-out panel lists it so its parts tie: dollars and cents, a margin to two places. */
export function formatExact(attr: StatementAttribute, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const signed = value * attr.sign;
  if (attr.displayFormat === 'multiple') return `${signed.toFixed(2)}x`;
  if (attr.displayFormat === 'ratio' || attr.dataType === 'PERCENTAGE') return `${(signed * 100).toFixed(2)}%`;
  const body = Math.abs(signed).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return signed < 0 ? `($${body})` : `$${body}`;
}

export function formatHeadline(attr: StatementAttribute, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (attr.displayFormat === 'multiple') return `${(value * attr.sign).toFixed(1)}x`;
  if (attr.displayFormat === 'ratio' || attr.dataType === 'PERCENTAGE') return percent(value * attr.sign);
  return millions(value * attr.sign);
}

/** How the twelve months behind a figure were arrived at, when not from four quarters: "pro forma", "as reported" or "partial". */
export function twelveMonthNote(attr: StatementAttribute, column: StatementColumn): string {
  if (!column.pinned || !column.twelve) return '';
  const formula = attr.formula;
  const code = formula && 'op' in formula && formula.op === 'trail' && 'ref' in formula.args[0] ? formula.args[0].ref : attr.code;
  const way = column.twelve[code];
  if (!way) return '';
  return way.kind === 'rolled' ? 'pro forma' : way.kind === 'reported' ? 'as reported' : way.kind === 'partial' ? 'partial' : '';
}

export function formatCaption(attr: StatementAttribute, column: StatementColumn, byCode: Map<string, StatementAttribute>): string {
  if (attr.captionDate) {
    const body = attr.captionDate === 'long' ? longDay(column.end) : shortDay(column.end);
    const note = twelveMonthNote(attr, column);
    return `${attr.captionPrefix}${body}${attr.captionSuffix}${note ? `, ${note}` : ''}`;
  }
  if (!attr.captionCode) return attr.captionPrefix || attr.captionSuffix ? `${attr.captionPrefix}${attr.captionSuffix}` : '';
  const target = byCode.get(attr.captionCode);
  const value = column.values[attr.captionCode];
  if (!target || value == null || !Number.isFinite(value)) return '—';
  const body = target.displayFormat === 'multiple'
    ? `${value.toFixed(1)}x`
    : target.displayFormat === 'ratio' || target.dataType === 'PERCENTAGE'
      ? percent(value)
      : millions(value);
  return `${attr.captionPrefix}${body}${attr.captionSuffix}`;
}

export function rowClass(attr: StatementAttribute): string {
  const kind = attr.role === 'section' ? 'band' : attr.role === 'line' || attr.role === 'ratio' ? '' : attr.role;
  return [kind, attr.indent ? 'indent' : '', attr.role === 'ratio' ? 'ratio' : ''].filter(Boolean).join(' ');
}

export const GRAIN_NOTE = {
  quarter: 'The twelve months through the latest actual quarter, then each quarter from the latest back.',
  month: 'Months from the latest back. Monthly flows divide each quarter into three. Balances stay at the quarter end.',
  statement: 'Twelve months through the latest actual quarter.',
} as const;

export interface FinancialsLoad {
  attributes: StatementAttribute[];
  layoutName: string | null;
  sections: RegisterSection[];
  periods: StatementPeriod[];
  /** Our underwritten case: the borrower's plan statements with basis UNDERWRITTEN, as known at the Known date. */
  underwritten: StatementPeriod[];
  /** The day the case in force was set (the latest STATEMENT_CASE_DATE on it), or null. */
  caseDate: string | null;
}

/**
 * The borrower's statement periods, laid out by the templates they were reported on (the
 * latest period sets wording and order). `current` says whether a page still wants the
 * answer; null means it no longer does.
 */
export async function loadFinancials(
  run: Run,
  input: { borrowerId?: string | null } & DealDates,
  current: (result: { aborted?: boolean }) => boolean = (result) => !result.aborted,
): Promise<Loaded<FinancialsLoad> | null> {
  const { borrowerId, asOfDate, knowledgeDate } = input;
    const result = await run<{
      periods: { edges: Array<{ node: Node }> };
      plans?: { edges: Array<{ node: Node }> };
      attributeRegister: RegisterAttribute[];
      attributeSections: RegisterSection[];
      domainTemplates: TemplateNode[];
    }>(BOOK, {
      // A deal with no borrower shows no statements; an id that links to nothing reads none.
      borrowerId: borrowerId || '00000000-0000-0000-0000-000000000000',
      asOfDate,
      knowledgeDate,
    });
    if (!current(result)) return null;
    if (result.error?.message) return { error: result.error.message };
    const catalog = statementAttributesFromRegister(result.data?.attributeRegister || []);
    const periodsOf = (edges: Array<{ node: Node }>, link: string) => edges
      .map((edge) => edge.node)
      .filter((node) => !borrowerId || node.childRelationships.some((rel) => rel.relationshipCode === link && rel.childEntityId === borrowerId))
      .map((node): StatementPeriod | null => {
        const end = periodEndValue(catalog, node.attributes, text);
        if (!end) return null;
        return {
          end,
          values: readStatementAmounts(catalog, node.attributes, amountOf),
          entityId: node.id,
          entityName: node.entityName || shortDay(end),
          periodType: periodTypeOf(node.attributes, text),
        };
      })
      .filter((period): period is StatementPeriod => period != null);
    const reported = periodsOf(result.data?.periods.edges || [], 'STATEMENT_ISSUER');
    // The projection is the borrower's forecast: its plan statements with basis FORECAST, after the last reported quarter.
    const forecastEdges = (result.data?.plans?.edges || []).filter((edge) => text(edge.node.attributes[BASIS_FIELD]).toUpperCase() === 'FORECAST');
    const next = withForecastQuarters(reported, periodsOf(forecastEdges, PLAN_STATEMENT_LINK), asOfDate || new Date().toISOString().slice(0, 10));
    const shown = borrowerId ? next : [];
    // Our underwritten case: plan statements with basis UNDERWRITTEN. The key allows one per quarter, so
    // re-underwriting replaces the figures and the Known date reads the case as it stood then.
    const caseEdges = (result.data?.plans?.edges || []).filter((edge) => text(edge.node.attributes[BASIS_FIELD]).toUpperCase() === UNDERWRITTEN_BASIS);
    const underwritten = borrowerId ? periodsOf(caseEdges, PLAN_STATEMENT_LINK).sort((a, b) => a.end.localeCompare(b.end)) : [];
    const caseDate = caseEdges
      .map((edge) => text(edge.node.attributes[CASE_DATE_FIELD]).slice(0, 10))
      .filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day))
      .sort()
      .pop() || null;

    // The statement lists the lines its template assigns. Periods that changed
    // template are merged, with the latest period setting wording and order.
    // If the lookup fails, every line in the catalog is listed.
    let layout: StatementLayout | null = null;
    const periodIds = shown.map((period) => period.entityId).filter((id): id is string => !!id);
    if (periodIds.length > 0) {
      const chosen = await run<{
        effectiveTemplates: Array<{ entityId: string; templateId: string | null }>;
      }>(TEMPLATES, { entityIds: periodIds, asOfDate });
      if (!current(chosen)) return null;
      const templateOf = new Map((chosen.data?.effectiveTemplates || []).map((row) => [row.entityId, row.templateId]));
      const templates = new Map((result.data?.domainTemplates || []).map((template) => [template.id, template]));
      const used: TemplateNode[] = [];
      for (const period of [...shown].sort((a, b) => a.end.localeCompare(b.end))) {
        const template = templates.get(templateOf.get(period.entityId || '') || '');
        if (!template) continue;
        const at = used.indexOf(template);
        if (at >= 0) used.splice(at, 1);
        used.push(template);
      }
      layout = mergeStatementLayouts(used.map(layoutOf));
    }

    return { value: {
      attributes: applyStatementLayout(catalog, layout),
      layoutName: layout?.name || null,
      sections: result.data?.attributeSections || [],
      periods: shown,
      underwritten,
      caseDate,
    } };
}

/**
 * One column of the grid. Against underwriting, a column holds actual less underwritten for each line,
 * with both sides kept so a cell can show how it is worked out; in the Statement view the twelve months
 * are four columns: actual, underwritten, the variance and the variance as a percent.
 */
export interface FinancialsColumn extends StatementColumn {
  kind?: 'actual' | 'case' | 'variance' | 'percent';
  actualValues?: Record<string, number | null>;
  caseValues?: Record<string, number | null>;
  /** The underwritten statement behind the column, for its sources. */
  caseEntityId?: string;
  caseEntityName?: string;
  /** Against underwriting: the underwritten column, for how its figures are worked out. */
  caseColumn?: StatementColumn;
}

/** Actual less underwritten for one line, or null when either is missing. */
export function varianceOf(actual: number | null | undefined, underwritten: number | null | undefined): number | null {
  if (actual == null || underwritten == null || !Number.isFinite(actual) || !Number.isFinite(underwritten)) return null;
  return actual - underwritten;
}

/** The variance as a share of the underwritten figure, in the line's own sign, or null when the case is zero. */
export function variancePercentOf(attr: StatementAttribute, actual: number | null | undefined, underwritten: number | null | undefined): number | null {
  const variance = varianceOf(actual, underwritten);
  if (variance == null || !underwritten || isRatioLine(attr)) return null;
  return (variance * attr.sign) / Math.abs(underwritten);
}

export function isRatioLine(attr: StatementAttribute): boolean {
  return attr.displayFormat === 'ratio' || attr.displayFormat === 'multiple' || attr.dataType === 'PERCENTAGE';
}

/** A variance as the grid shows it: money in the line's sign, a margin in points, a multiple in turns. */
export function formatVariance(attr: StatementAttribute, value: number | null): string {
  if (attr.role === 'section') return '';
  if (value == null || !Number.isFinite(value)) return '—';
  const signed = value * attr.sign;
  const plus = signed > 0 ? '+' : '';
  if (attr.displayFormat === 'multiple') return `${plus}${signed.toFixed(1)}x`;
  if (attr.displayFormat === 'ratio' || attr.dataType === 'PERCENTAGE') return `${plus}${(signed * 100).toFixed(1)} pts`;
  return money(signed, attr.blankZero);
}

export function formatVariancePercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
}

export const SHOW_NOTE: Record<FinancialsShow, string | null> = {
  reported: null,
  underwritten: 'Our underwritten case: its twelve months to the latest actual quarter, then each quarter from the latest back.',
  against: 'Actual less underwritten. On the income statement a positive figure is better than the case. Margins are in points.',
};

/**
 * The periods as the grid lays them out, latest first. The twelve months come first, then the actual
 * periods from the latest back. With the forecast on, the forecast periods come before the twelve
 * months, furthest first, so the whole row runs back in time and the latest actual period stays
 * just right of the twelve months. forecastStart marks the edge between forecast and actual (its
 * left rule), on the twelve months (or the latest actual period when there is no twelve months).
 */
export function newestFirst<T extends StatementColumn>(pinned: T | null, periods: T[], forecast: boolean): T[] {
  const latestFirst = (list: T[]) => [...list].sort((a, b) => b.end.localeCompare(a.end));
  const actual = latestFirst(periods.filter((column) => column.actual)).map((column) => ({ ...column, forecastStart: false }));
  const later = forecast ? latestFirst(periods.filter((column) => !column.actual)).map((column) => ({ ...column, forecastStart: false })) : [];
  const shown = [...(pinned ? [{ ...pinned, forecastStart: false }] : []), ...actual];
  if (later.length && shown.length) shown[0] = { ...shown[0], forecastStart: true };
  return [...later, ...shown];
}

/** Whether the book has periods after the latest actual one, which the Forecast switch shows. */
export function hasForecast(columns: StatementColumn[]): boolean {
  return columns.some((column) => !column.actual);
}

/** What the tab draws for the grain, section and view picked: the statement book, its columns and the lines shown. */
export function financialsView(input: {
  periods: StatementPeriod[]; attributes: StatementAttribute[]; sections: RegisterSection[];
  asOfDate: string; grain: 'quarter' | 'month' | 'statement'; section: string;
  underwritten?: StatementPeriod[]; caseDate?: string | null; show?: FinancialsShow;
  /** Show the periods after the latest actual one: the borrower's forecast, or the case's later quarters. Off by default. */
  forecast?: boolean;
}) {
  const { periods, attributes, sections, asOfDate, grain, section } = input;
  const underwritten = input.underwritten || [];
  const show: FinancialsShow = input.show || 'reported';
  const forecast = input.forecast === true;
  const book = projectStatementBook(periods, attributes, asOfDate, grain);
  const shownSections = gridSections(attributes, sections);
  const openSection = section !== 'all' && shownSections.includes(section) ? section : 'all';
  const headlines = headlineAttributes(attributes);
  const byCode = new Map(attributes.map((attr) => [attr.code, attr]));
  const pinned = book.pinned;
  const visibleLines = shownSections
    .filter((name) => openSection === 'all' || name === openSection)
    .flatMap((name) => linesForSection(attributes, name, grain))
    .filter((line) => line.role !== 'section');

  // The case is projected the way the reports are, cut at the latest actual quarter, so its twelve
  // months end on the same quarter as the reported twelve months and its quarters line up by key.
  const caseBook = projectStatementBook(underwritten, attributes, pinned?.end || asOfDate, grain);
  const asCase = (column: StatementColumn): FinancialsColumn => ({ ...column, kind: 'case', sublabel: column.pinned ? column.sublabel : 'Underwritten' });
  const caseColumns: FinancialsColumn[] = newestFirst(
    caseBook.pinned ? asCase(caseBook.pinned) : null,
    grain === 'statement' ? [] : caseBook.columns.map(asCase),
    forecast,
  );
  // The comparison pairs quarters by key, so it reads every case quarter, shown or not.
  const caseByKey = new Map([...(caseBook.pinned ? [asCase(caseBook.pinned)] : []), ...caseBook.columns.map(asCase)].map((column) => [column.key, column]));
  const reportedColumns: FinancialsColumn[] = newestFirst<FinancialsColumn>(pinned, grain === 'statement' ? [] : book.columns, forecast);

  // Against the case: every actual column the case also has, the twelve months then the latest back.
  const compared = reportedColumns
    .filter((column) => column.actual && caseByKey.has(column.key))
    .map((column): FinancialsColumn => {
      const other = caseByKey.get(column.key)!;
      const values: Record<string, number | null> = {};
      for (const attr of attributes) values[attr.code] = varianceOf(column.values[attr.code], other.values[attr.code]);
      return {
        ...column,
        kind: 'variance',
        sublabel: column.pinned ? column.sublabel : 'vs underwritten',
        forecastStart: false,
        values,
        actualValues: column.values,
        caseValues: other.values,
        caseEntityId: other.entityId,
        caseEntityName: other.entityName,
        caseColumn: other,
      };
    });
  const ltm = compared.find((column) => column.pinned) || null;
  const againstColumns: FinancialsColumn[] = grain === 'statement'
    ? (ltm ? [
      { ...ltm, key: 'ltm-actual', label: 'Actual', sublabel: 'LTM', kind: 'actual', values: ltm.actualValues || {} },
      { ...ltm, ...(ltm.caseColumn || {}), key: 'ltm-case', label: 'Underwritten', sublabel: 'LTM', kind: 'case', values: ltm.caseValues || {}, entityId: ltm.caseEntityId, entityName: ltm.caseEntityName },
      { ...ltm, key: 'ltm-variance', label: 'Variance', sublabel: 'LTM', kind: 'variance' },
      { ...ltm, key: 'ltm-percent', label: 'Variance %', sublabel: 'LTM', kind: 'percent' },
    ] : [])
    : compared;

  const columns: FinancialsColumn[] = show === 'underwritten' ? caseColumns : show === 'against' ? againstColumns : reportedColumns;
  const labelColumn = show === 'underwritten'
    ? caseColumns[0] || null
    : pinned || [...book.columns].reverse().find((column) => column.entityId) || null;
  return {
    book, caseBook, show, forecast, caseDate: input.caseDate || null, hasCase: underwritten.length > 0,
    forecastOnFile: show === 'underwritten' ? hasForecast(caseBook.columns) : show === 'reported' && hasForecast(book.columns),
    shownSections, openSection, headlines, byCode, columns, pinned, labelColumn, visibleLines, compared,
  };
}

/** The tab as the assistant reads it: every view, whichever is open. */
export function financialsTab(input: {
  view: ReturnType<typeof financialsView>; loading: boolean; borrowerName?: string | null;
  grain: 'quarter' | 'month' | 'statement'; layoutName: string | null;
}): SurfaceTab {
  const { loading, borrowerName, grain, layoutName } = input;
  const { book, caseBook, openSection, pinned, headlines, visibleLines, compared, show, caseDate, hasCase, forecast } = input.view;
  // The tab's own order: the twelve months, then the actual periods from the latest back. The forecast is
  // published whether or not it is switched on, nearest first.
  const reported = newestFirst(pinned, book.columns, false);
  const ahead = book.columns.filter((column) => !column.actual);
  const lineValues = (values: Record<string, number | null>) => Object.fromEntries(visibleLines.map((line) => [line.name, values[line.code] ?? null]));
  return {
  ...FINANCIALS_TAB,
  howToRead: 'columns are the twelve months (LTM) then the reported periods from the latest back, the order the grid shows them. forecast is the borrower\'s forecast for the quarters after its last report, nearest first; the grid hides it unless Forecast is on (forecastShown), and then shows it left of the twelve months, furthest first. headlines are the latest reported figures. twelveMonths says how the LTM column was arrived at: four quarters added up; partial when fewer than four quarters are on file and no twelve-month statement (it is then not a full year); as reported from a twelve-month statement (LTM or full year) at the same quarter end; or pro forma, that statement plus each quarter since less the same quarter a year before (a quarter of the statement where that quarter is not on file). underwritten is our underwritten case (the plan statements with basis Underwritten), dated caseDate; its first column is its twelve months to the latest actual quarter, then its quarters from the latest back; projected marks its quarters after the latest actual one. againstUnderwriting sets each actual period the case also has beside the case: variance is actual less underwritten in stored figures (costs are stored positive, so a cost above the case is a positive variance); variancePercent is in the line\'s displayed sign, so on the income statement positive is better than the case. Ratios have no percent. Only the open section\'s lines are included. shownAs is the view open on the page.',
  data: loading ? null : {
    borrower: borrowerName || null,
    grain,
    section: openSection,
    shownAs: show,
    forecastShown: forecast,
    layout: layoutName,
    from: book.firstEnd,
    through: book.lastEnd,
    actualThrough: pinned?.end || null,
    twelveMonths: pinned ? {
      shownAs: pinned.sublabel || 'Four quarters',
      startsFrom: pinned.start ? { statement: pinned.start.label, end: pinned.start.end } : null,
      lines: Object.fromEntries(visibleLines.filter((line) => pinned.twelve?.[line.code]).map((line) => [line.name, twelveMonthNote(line, pinned) || (pinned.twelve?.[line.code]?.kind === 'balance' ? 'balance' : 'four quarters')])),
    } : null,
    headlines: headlines.map((attr) => ({
      name: attr.name,
      value: pinned ? pinned.values[attr.code] ?? null : null,
    })),
    columns: reported.slice(0, 16).map((column) => ({
      label: column.label,
      end: column.end,
      actual: column.actual,
      values: lineValues(column.values),
    })),
    forecast: ahead.slice(0, 12).map((column) => ({
      label: column.label,
      end: column.end,
      values: lineValues(column.values),
    })),
    underwritten: hasCase ? {
      caseDate,
      columns: newestFirst(caseBook.pinned, caseBook.columns, true).slice(0, 20).map((column) => ({
        label: column.label,
        end: column.end,
        projected: !column.actual,
        values: lineValues(column.values),
      })),
    } : null,
    againstUnderwriting: compared.length ? compared.slice(0, 9).map((column) => ({
      label: column.label,
      end: column.end,
      lines: Object.fromEntries(visibleLines.map((line) => [line.name, {
        actual: column.actualValues?.[line.code] ?? null,
        underwritten: column.caseValues?.[line.code] ?? null,
        variance: column.values[line.code] ?? null,
        variancePercent: variancePercentOf(line, column.actualValues?.[line.code], column.caseValues?.[line.code]),
      }])),
    })) : null,
  },
};
}
