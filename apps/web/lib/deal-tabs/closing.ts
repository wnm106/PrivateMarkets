/**
 * The deal's closing tab: its query, load and story, shared by the tab
 * (DealClosing.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the Closing tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const CLOSING_TAB = {
  label: 'Closing',
  purpose: 'Whether the deal is on track to close and fund: closing conditions, documents and each fund\'s cash for the funding call.',
};

export const WORKSTREAM: Record<string, string> = {
  LEGAL: 'Legal and documentation',
  DILIGENCE: 'Diligence and approvals',
  COMPLIANCE: 'Compliance and funding',
  AGENT: 'Agent and closing',
};

export const OWNER: Record<string, string> = {
  COUNSEL: 'Counsel',
  DEAL_TEAM: 'Deal team',
  COMPLIANCE: 'Compliance',
  PORTFOLIO_MANAGER: 'Portfolio manager',
  FINANCE: 'Finance',
  AGENT: 'Agent',
};

export const CONDITION_STATUS: Record<string, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  COMPLETE: 'Complete',
  BLOCKED: 'Blocked',
  WAIVED: 'Waived',
};

export const DOCUMENT_STATUS: Record<string, string> = {
  DRAFT: 'Draft',
  IN_REVIEW: 'In review',
  EXECUTED: 'Executed',
};

export const FUNDING_STATUS: Record<string, string> = {
  DRAFT: 'Draft',
  APPROVED: 'Approved',
  ISSUED: 'Issued',
  FUNDED: 'Funded',
};

export const LINK_TAB: Record<string, string> = {
  CAPITAL: 'Allocation',
  COMPLIANCE: 'Compliance',
  FUNDING: 'Funding',
};

export interface Rel {
  childEntityId: string;
  childEntityName: string;
  relationshipCode: string;
}

export interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  childRelationships: Rel[];
}

export interface Condition {
  id: string;
  title: string;
  workstream: string;
  owner: string;
  due: string;
  status: string;
  link: string;
  order: number;
}

export interface DocumentRow {
  id: string;
  title: string;
  parties: string;
  version: string;
  required: number;
  received: number;
  status: string;
  order: number;
}

export interface FlowRow {
  id: string;
  fundId?: string;
  fundName: string;
  cash: number;
  line: number;
  call: number;
  status: string;
}

export const BOOK = `
  query ClosingBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    conditions: entities(filter: { domainCode: "CLOSING_CONDITION", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "CONDITION_DEAL" } }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    documents: entities(filter: { domainCode: "DEAL_DOCUMENT", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "DOC_DEAL" } }, pagination: { first: 300 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    plans: entities(filter: { domainCode: "DEAL_FUNDING_PLAN", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "FUNDING_DEAL" } }, pagination: { first: 300 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
  }
`;

export function named(raw: unknown, labels: Record<string, string>): string {
  const text = attributeText(raw).trim();
  return labels[text] || text;
}

export function codeOf(raw: unknown): string {
  return attributeText(raw).trim();
}

export function amountOf(raw: unknown): number {
  const value = Number(attributeText(raw).replace(/[$,]/g, ''));
  return Number.isFinite(value) ? value : 0;
}

export function child(node: Node, code: string): Rel | undefined {
  return node.childRelationships.find((rel) => rel.relationshipCode === code);
}

export function dayNumber(value: string): number {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return NaN;
  return Date.UTC(year, month - 1, day);
}

export function formatDay(value: string): string {
  const stamp = dayNumber(value);
  if (!Number.isFinite(stamp)) return value || '—';
  return new Date(stamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function daysBetween(later: string, earlier: string): number {
  const end = dayNumber(later);
  const start = dayNumber(earlier);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return 0;
  return Math.round((end - start) / 86_400_000);
}

export function millions(amount: number): string {
  const value = amount / 1_000_000;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
}

export function plain(amount: number): string {
  return (amount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function settled(status: string): boolean {
  return status === 'COMPLETE' || status === 'WAIVED';
}

export interface ClosingLoad {
  conditions: Condition[];
  documents: DocumentRow[];
  flows: FlowRow[];
}

/** The deal's closing conditions, documents and funding plans. */
export async function loadClosing(run: Run, input: { dealId: string } & DealDates): Promise<Loaded<ClosingLoad>> {
  const { dealId } = input;
  const result = await run<{
    conditions: { edges: Array<{ node: Node }> };
    documents: { edges: Array<{ node: Node }> };
    plans: { edges: Array<{ node: Node }> };
  }>(BOOK, { dealId, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate });
  return outcome(result, () => ({
    conditions: (result.data?.conditions.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'CONDITION_DEAL')?.childEntityId === dealId)
      .map((node): Condition => ({
        id: node.id,
        title: node.entityName,
        workstream: codeOf(node.attributes.CONDITION_WORKSTREAM),
        owner: codeOf(node.attributes.CONDITION_OWNER),
        due: codeOf(node.attributes.CONDITION_DUE_DATE).slice(0, 10),
        status: codeOf(node.attributes.CONDITION_STATUS) || 'OPEN',
        link: codeOf(node.attributes.CONDITION_LINK_TAB),
        order: amountOf(node.attributes.CONDITION_ORDER),
      }))
      .sort((a, b) => a.order - b.order),
    documents: (result.data?.documents.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'DOC_DEAL')?.childEntityId === dealId)
      .map((node): DocumentRow => ({
        id: node.id,
        title: node.entityName,
        parties: codeOf(node.attributes.DOC_PARTIES),
        version: codeOf(node.attributes.DOC_VERSION) || 'Not started',
        required: amountOf(node.attributes.DOC_SIGNATURES_REQUIRED),
        received: amountOf(node.attributes.DOC_SIGNATURES_RECEIVED),
        status: codeOf(node.attributes.DOC_STATUS) || 'DRAFT',
        order: amountOf(node.attributes.DOC_ORDER),
      }))
      .sort((a, b) => a.order - b.order),
    flows: (result.data?.plans.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'FUNDING_DEAL')?.childEntityId === dealId)
      .map((node): FlowRow => {
        const fund = child(node, 'FUNDING_FUND');
        return {
          id: node.id,
          fundId: fund?.childEntityId,
          fundName: fund?.childEntityName || node.entityName,
          cash: amountOf(node.attributes.FUNDING_CASH_AMOUNT),
          line: amountOf(node.attributes.FUNDING_LINE_AMOUNT),
          call: amountOf(node.attributes.FUNDING_CALL_AMOUNT),
          status: codeOf(node.attributes.FUNDING_STATUS) || 'DRAFT',
        };
      })
      .sort((a, b) => a.fundName.localeCompare(b.fundName)),
  }));
}

/** The counts the tab heads with: conditions settled, overdue and blocked, funding, and how far away the close is. */
export function closingFigures(input: { conditions: Condition[]; flows: FlowRow[]; closeDate?: string | null; asOfDate: string }) {
  const { conditions, flows, closeDate, asOfDate } = input;
  const complete = conditions.filter((row) => settled(row.status)).length;
  const overdue = conditions.filter((row) => row.due && !settled(row.status) && daysBetween(asOfDate, row.due) > 0).length;
  const blocked = conditions.filter((row) => row.status === 'BLOCKED').length;
  const onTrack = overdue === 0 && blocked === 0;
  const funded = flows.reduce((sum, row) => sum + row.cash + row.line + row.call, 0);
  const flowStatus = flows.length && flows.every((row) => row.status === flows[0].status) ? flows[0].status : '';
  const away = closeDate ? daysBetween(closeDate, asOfDate) : null;
  const awayLabel = away === null
    ? ''
    : away > 1 ? `${away} days away`
      : away === 1 ? 'Tomorrow'
        : away === 0 ? 'Today'
          : away === -1 ? '1 day past'
            : `${Math.abs(away)} days past`;
  return { complete, overdue, blocked, onTrack, funded, flowStatus, away, awayLabel };
}

/** The tab as the assistant reads it. */
export function closingTab(input: ClosingLoad & { closeDate?: string | null; figures: ReturnType<typeof closingFigures> }): SurfaceTab {
  const { conditions, documents, flows, closeDate, figures } = input;
  return {
    ...CLOSING_TAB,
    howToRead: 'onTrack, overdue and blocked count the closing conditions. funding is per fund: cash and credit line available against the call.',
    data: {
      closeDate: closeDate || null,
      timing: figures.awayLabel || null,
      onTrack: figures.onTrack,
      overdue: figures.overdue,
      blocked: figures.blocked,
      funded: figures.funded,
      conditions: conditions.map((row) => ({
        title: row.title,
        workstream: row.workstream,
        owner: row.owner,
        due: row.due,
        status: row.status,
      })),
      documents: documents.map((row) => ({
        title: row.title,
        status: row.status,
        received: row.received,
        required: row.required,
      })),
      funding: flows.map((row) => ({
        fund: row.fundName,
        cash: row.cash,
        line: row.line,
        call: row.call,
        status: row.status,
      })),
    },
  };
}
