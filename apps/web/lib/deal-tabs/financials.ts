/**
 * The deal's financials tab: its query, load and story, shared by the tab
 * (DealFinancials.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import {
  applyStatementLayout, gridSections, headlineAttributes, linesForSection, mergeStatementLayouts, periodEndValue,
  PLAN_BASIS_FIELD, PLAN_STATEMENT_LINK, projectStatementBook, readStatementAmounts, statementAttributesFromRegister, withForecastQuarters,
  type RegisterAttribute, type RegisterSection, type StatementAttribute, type StatementColumn, type StatementLayout, type StatementPeriod,
} from '@tapestrai/graphql/src/lib/statement-book';
import { type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the Financials tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const FINANCIALS_TAB = {
  label: 'Financials',
  purpose: 'The borrower\'s financial statements by period: actuals and the projection, for the open statement section.',
};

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

// Only the borrower's statements: the periods linked to it as their issuer, and its plans (budgets and forecasts).
export const BOOK = `
  query StatementBook($borrowerId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    periods: entities(filter: { domainCode: "STATEMENT_PERIOD", isActive: true, hasChild: { entityId: $borrowerId, relationshipCode: "STATEMENT_ISSUER" } }, pagination: { first: 800 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
    plans: entities(filter: { domainCode: "STATEMENT_PERIOD", isActive: true, hasChild: { entityId: $borrowerId, relationshipCode: "STATEMENT_PLAN_ISSUER" } }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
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

export function formatHeadline(attr: StatementAttribute, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (attr.displayFormat === 'multiple') return `${(value * attr.sign).toFixed(1)}x`;
  if (attr.displayFormat === 'ratio' || attr.dataType === 'PERCENTAGE') return percent(value * attr.sign);
  return millions(value * attr.sign);
}

export function formatCaption(attr: StatementAttribute, column: StatementColumn, byCode: Map<string, StatementAttribute>): string {
  if (attr.captionDate) {
    const body = attr.captionDate === 'long' ? longDay(column.end) : shortDay(column.end);
    return `${attr.captionPrefix}${body}${attr.captionSuffix}`;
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
  quarter: 'The first column is the twelve months through the latest actual quarter.',
  month: 'Monthly flows divide each quarter into three. Balances stay at the quarter end.',
  statement: 'Twelve months through the latest actual quarter.',
} as const;

export interface FinancialsLoad {
  attributes: StatementAttribute[];
  layoutName: string | null;
  sections: RegisterSection[];
  periods: StatementPeriod[];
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
        };
      })
      .filter((period): period is StatementPeriod => period != null);
    const reported = periodsOf(result.data?.periods.edges || [], 'STATEMENT_ISSUER');
    // The projection is the borrower's forecast: its plan statements with basis FORECAST, after the last reported quarter.
    const forecastEdges = (result.data?.plans?.edges || []).filter((edge) => text(edge.node.attributes[PLAN_BASIS_FIELD]).toUpperCase() === 'FORECAST');
    const next = withForecastQuarters(reported, periodsOf(forecastEdges, PLAN_STATEMENT_LINK), asOfDate || new Date().toISOString().slice(0, 10));
    const shown = borrowerId ? next : [];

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
    } };
}

/** What the tab draws for the grain and section picked: the statement book, its columns and the lines shown. */
export function financialsView(input: {
  periods: StatementPeriod[]; attributes: StatementAttribute[]; sections: RegisterSection[];
  asOfDate: string; grain: 'quarter' | 'month' | 'statement'; section: string;
}) {
  const { periods, attributes, sections, asOfDate, grain, section } = input;
  const book = projectStatementBook(periods, attributes, asOfDate, grain);
  const shownSections = gridSections(attributes, sections);
  const openSection = section !== 'all' && shownSections.includes(section) ? section : 'all';
  const headlines = headlineAttributes(attributes);
  const byCode = new Map(attributes.map((attr) => [attr.code, attr]));
  const columns = grain === 'statement'
    ? (book.pinned ? [book.pinned] : [])
    : [...(book.pinned ? [book.pinned] : []), ...book.columns];
  const pinned = book.pinned;
  const labelColumn = pinned || [...columns].reverse().find((column) => column.entityId) || null;
  const visibleLines = shownSections
    .filter((name) => openSection === 'all' || name === openSection)
    .flatMap((name) => linesForSection(attributes, name, grain))
    .filter((line) => line.role !== 'section');
  return { book, shownSections, openSection, headlines, byCode, columns, pinned, labelColumn, visibleLines };
}

/** The tab as the assistant reads it. */
export function financialsTab(input: {
  view: ReturnType<typeof financialsView>; loading: boolean; borrowerName?: string | null;
  grain: 'quarter' | 'month' | 'statement'; layoutName: string | null;
}): SurfaceTab {
  const { loading, borrowerName, grain, layoutName } = input;
  const { book, openSection, pinned, headlines, columns, visibleLines } = input.view;
  return {
  ...FINANCIALS_TAB,
  howToRead: 'Each column is a period. actual is true for reported periods and false for projected ones, which are the borrower\'s forecast for the quarters after its last report. headlines are the latest reported figures. Only the open section\'s lines are included.',
  data: loading ? null : {
    borrower: borrowerName || null,
    grain,
    section: openSection,
    layout: layoutName,
    from: book.firstEnd,
    through: book.lastEnd,
    actualThrough: pinned?.end || null,
    headlines: headlines.map((attr) => ({
      name: attr.name,
      value: pinned ? pinned.values[attr.code] ?? null : null,
    })),
    columns: columns.slice(0, 16).map((column) => ({
      label: column.label,
      end: column.end,
      actual: column.actual,
      values: Object.fromEntries(visibleLines.map((line) => [line.name, column.values[line.code] ?? null])),
    })),
  },
};
}
