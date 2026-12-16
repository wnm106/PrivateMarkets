/**
 * The CRM book as the surface reads it, through the public GraphQL schema with the user's As Of
 * and Knowledge dates (crmBook, packages/graphql/src/lib/crm-store.ts), and the CRM's writes.
 * The types mirror what that query returns; the surface may not import the platform's code.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';

export interface CrmListValue { code: string; label: string; order: number; metadata: Record<string, unknown> }
export interface CrmRecord { id: string; code: string; name: string; values: Record<string, string> }
export interface CrmRoleLink { roleCode: string; linkCode: string; recordId: string; recordCode: string; recordName: string; recordDomain: string; companyId: string }
export interface CrmAffiliation extends CrmRecord { contactId: string | null; companyId: string | null }
export interface CrmParty { entityId: string | null; address: string | null; name: string | null; role: string; internal: boolean }
export interface CrmInteraction {
  id: string; kind: string; subject: string; occurredAt: string; endsAt: string | null; direction: string | null; source: string;
  location: string | null; private: boolean; dueOn: string | null; doneAt: string | null; createdBy: string | null; createdAt: string;
  hasBody: boolean; snippet: string; attachments: number; documentId: string | null; parties: CrmParty[];
}
export interface CrmStaged {
  id: string; address: string; name: string | null; firstName: string | null; lastName: string | null; domain: string | null;
  companyId: string | null; companyName: string | null; status: string; contactId: string | null; seen: number;
  firstSeenAt: string; lastSeenAt: string; lastInteractionId: string | null; lastSubject: string | null; decidedAt: string | null; note: string | null;
}
export interface CrmBook {
  asOf: string;
  knowledge: string;
  activityFrom: string;
  lists: Record<string, CrmListValue[]>;
  /** Attribute code to attribute id, for the codes the book reads. */
  attributes: Record<string, string>;
  companies: CrmRecord[];
  contacts: CrmRecord[];
  affiliations: CrmAffiliation[];
  roleLinks: CrmRoleLink[];
  unlinked: Record<string, Array<{ id: string; code: string; name: string; domain: string }>>;
  interactions: CrmInteraction[];
  lastTouches: Array<{ entityId: string; at: string; kind: string; interactionId: string }>;
  staged: CrmStaged[];
  internalDomains: string[];
  canWrite: boolean;
  userId: string | null;
}

/**
 * The Knowledge date as the API reads it. A bare day means what was known by the end of
 * that day; today (or later) means now. A datetime passes through.
 */
export function knowledgeArg(knowledgeDate: string | null | undefined): string | null {
  const text = (knowledgeDate || '').trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const today = new Date().toISOString().slice(0, 10);
    return text >= today ? null : `${text}T23:59:59.999Z`;
  }
  return text;
}

const BOOK = `query CrmBook($asOfDate: Date, $knowledgeDate: DateTime) {
  crmBook(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

export async function loadBook(host: SurfaceHost): Promise<{ book: CrmBook | null; error: string | null }> {
  const r = await host.query<{ crmBook: CrmBook }>(BOOK, { asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { book: null, error: r.error.message };
  return { book: r.data?.crmBook ?? null, error: r.data?.crmBook ? null : 'Nothing came back.' };
}

export interface InteractionDetail {
  id: string; kind: string; subject: string; occurredAt: string; bodyText: string | null; createdAt: string; updatedAt: string;
  parties: CrmParty[]; attachments: Array<{ id: string; fileName: string; mediaType: string | null; sizeBytes: number | null; documentId: string | null }>;
}

export async function loadInteraction(host: SurfaceHost, id: string): Promise<{ detail: InteractionDetail | null; error: string | null }> {
  const r = await host.query<{ crmInteraction: InteractionDetail | null }>(`query CrmInteraction($id: ID!) { crmInteraction(id: $id) }`, { id }, 'network-only');
  if (r.error) return { detail: null, error: r.error.message };
  return { detail: r.data?.crmInteraction ?? null, error: r.data?.crmInteraction ? null : 'It is no longer there, or it is private.' };
}

export interface SearchHit { id: string; kind: string; subject: string; occurredAt: string; headline: string; parties: CrmParty[] }

export async function searchActivity(host: SurfaceHost, query: string): Promise<{ hits: SearchHit[]; error: string | null }> {
  const r = await host.query<{ crmSearch: SearchHit[] }>(`query CrmSearch($query: String!) { crmSearch(query: $query, limit: 50) }`, { query }, 'network-only');
  return { hits: r.data?.crmSearch ?? [], error: r.error?.message ?? null };
}

async function run<T>(host: SurfaceHost, gql: string, variables: Record<string, unknown>, field: string): Promise<{ data: T | null; error: string | null }> {
  const r = await host.mutate<Record<string, T>>(gql, variables);
  if (r.error) return { data: null, error: r.error.message };
  return { data: (r.data?.[field] ?? null) as T | null, error: null };
}

export interface PartyInput { entityId?: string | null; address?: string | null; name?: string | null; role?: string | null }
export interface InteractionInput {
  id?: string | null; kind: string; subject: string; occurredAt: string; endsAt?: string | null; direction?: string | null;
  bodyText?: string | null; location?: string | null; private?: boolean; dueOn?: string | null; done?: boolean; parties?: PartyInput[];
}

export const saveInteraction = (host: SurfaceHost, input: InteractionInput) =>
  run<{ id: string; created: boolean; staged: number }>(host, `mutation CrmSave($input: JSON!) { crmSaveInteraction(input: $input) }`, { input }, 'crmSaveInteraction');

export const removeInteraction = (host: SurfaceHost, id: string) =>
  run<boolean>(host, `mutation CrmRemove($id: ID!) { crmRemoveInteraction(id: $id) }`, { id }, 'crmRemoveInteraction');

export interface NewContact { firstName: string; lastName: string; email?: string; phoneWork?: string; phoneMobile?: string; companyId?: string | null; role?: string | null; title?: string | null }

export const createContact = (host: SurfaceHost, input: NewContact) =>
  run<{ contactId: string; affiliationId: string | null }>(host, `mutation CrmContact($input: JSON!) { crmCreateContact(input: $input) }`, { input }, 'crmCreateContact');

export const createAffiliation = (host: SurfaceHost, input: { contactId: string; companyId: string; role?: string | null; title?: string | null; primary?: boolean }) =>
  run<string>(host, `mutation CrmAffiliation($input: JSON!) { crmCreateAffiliation(input: $input) }`, { input }, 'crmCreateAffiliation');

export const createCompany = (host: SurfaceHost, input: { name: string; values: Record<string, string>; roleRecordIds?: string[] }) =>
  run<string>(host, `mutation CrmCompany($input: JSON!) { crmCreateCompany(input: $input) }`, { input }, 'crmCreateCompany');

export const makeCompanies = (host: SurfaceHost, recordIds: string[]) =>
  run<{ created: number; linked: number }>(host, `mutation CrmMake($recordIds: [ID!]!) { crmMakeCompanies(recordIds: $recordIds) }`, { recordIds }, 'crmMakeCompanies');

export const linkRoleRecords = (host: SurfaceHost, companyId: string, recordIds: string[]) =>
  run<number>(host, `mutation CrmLink($companyId: ID!, $recordIds: [ID!]!) { crmLinkRoleRecords(companyId: $companyId, recordIds: $recordIds) }`, { companyId, recordIds }, 'crmLinkRoleRecords');

export const decideStaged = (host: SurfaceHost, input: { id: string; action: string; contactId?: string | null; note?: string | null; contact?: Partial<NewContact> | null }) =>
  run<{ status: string; contactId: string | null; interactionsLinked: number }>(host,
    `mutation CrmDecide($id: ID!, $action: String!, $contactId: ID, $note: String, $contact: JSON) { crmDecideStaged(id: $id, action: $action, contactId: $contactId, note: $note, contact: $contact) }`,
    input, 'crmDecideStaged');

export const saveInternalDomains = (host: SurfaceHost, domains: string[]) =>
  run<string[]>(host, `mutation CrmDomains($domains: [String!]!) { crmSaveInternalDomains(domains: $domains) }`, { domains }, 'crmSaveInternalDomains');
