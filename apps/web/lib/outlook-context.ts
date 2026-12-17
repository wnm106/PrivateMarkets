/**
 * The Outlook pane's context for an open email (docs/CRM.md, "Outlook add-in"):
 * whether it is already in the CRM, how the CRM knows each address on it, and a card
 * for every record it touches.
 *
 * People and companies get the CRM's own card (surfaces/crm/src/lib/publish.ts
 * recordCard): the same story the surface's tabs publish, read once from the CRM book.
 * Other records (a deal, a fund, an issuer) are listed with where they open; the pane
 * reads each one's registered surface on demand (apps/web/app/api/outlook/record).
 * Served by apps/web/app/api/outlook/context: it builds cards with the surface's own code,
 * which the GraphQL package may not import.
 *
 * Records come from the email when it is synced (everyone on it and everything tagged),
 * else from the addresses on it, then each company's role records and the records the
 * role's `related` relationships tie to them (a deal to its issuer or sponsor).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Context } from '@tapestrai/graphql/src/context';
import { links, loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import { loadCrmBook, matchAddresses, type AddressMatch, type CrmBook } from '@tapestrai/graphql/src/lib/crm-store';
import { syncedEmail } from '@tapestrai/graphql/src/lib/crm-email';
import { recordCard } from '@surfaces/crm/src/lib/publish';
import { Ctx } from '@surfaces/crm/src/lib/view';
import { recordHref } from '@surfaces/crm/src/lib/routes';
import type { CrmBook as SurfaceBook } from '@surfaces/crm/src/lib/data';

export interface EmailRecord {
  id: string;
  name: string;
  domainCode: string;
  domainName: string;
  /** Why it is shown: "On the email", "Tagged", "Company of …", "Borrower record of …", "Deal of …". */
  why: string[];
  /** Tagged to the synced email by hand (can be untagged). */
  tagged: boolean;
  href: string;
  /** The CRM's card, for a company or a person. */
  card: Record<string, unknown> | null;
}

export interface EmailContext {
  asOf: string;
  canWrite: boolean;
  synced: Record<string, unknown> | null;
  addresses: AddressMatch[];
  records: EmailRecord[];
}

interface Party { entityId: string | null; address: string | null; name: string | null; role: string; internal: boolean }

/** At most this many records are listed beside one email. */
const MAX_RECORDS = 40;

async function domainNames(supabase: SupabaseClient, codes: string[]): Promise<Map<string, string>> {
  if (!codes.length) return new Map();
  const { data } = await supabase.schema('metadata_register').from('domain_types').select('domain_code, domain_name').in('domain_code', codes);
  return new Map((data || []).map((row: { domain_code: string; domain_name: string }) => [row.domain_code, row.domain_name]));
}

export async function emailContext(context: Context, input: { internetMessageId?: string | null; addresses?: string[] | null }): Promise<EmailContext> {
  const supabase = context.supabase;
  const book = await loadCrmBook(supabase, {}, context.user?.id ?? null);
  const [addresses, synced] = await Promise.all([
    matchAddresses(context, input.addresses || [], book),
    syncedEmail(supabase, input.internetMessageId),
  ]);
  return { asOf: book.asOf, canWrite: book.canWrite, synced, addresses, records: await recordsFor(supabase, book, addresses, synced) };
}

async function recordsFor(supabase: SupabaseClient, book: CrmBook, addresses: AddressMatch[], synced: Record<string, unknown> | null): Promise<EmailRecord[]> {
  const ctx = new Ctx(book as unknown as SurfaceBook);
  const why = new Map<string, string[]>();
  const tagged = new Set<string>();
  const add = (id: string | null | undefined, reason: string) => {
    if (!id) return;
    const list = why.get(id) ?? [];
    if (!list.includes(reason)) list.push(reason);
    why.set(id, list);
  };

  const parties = ((synced?.parties as Party[] | undefined) || []);
  if (synced) {
    for (const party of parties) {
      if (!party.entityId) continue;
      if (party.role === 'TAGGED') { tagged.add(party.entityId); add(party.entityId, 'Tagged'); } else add(party.entityId, 'On the email');
    }
  }
  for (const match of addresses) if (match.contactId && !match.internal) add(match.contactId, 'On the email');

  // Each person's company, and each company's role records and the records tied to those.
  for (const id of [...why.keys()]) {
    const main = ctx.contact.has(id) ? ctx.mainAffiliation(id) : null;
    if (main?.companyId) add(main.companyId, `Company of ${ctx.nameOf(id)}`);
  }
  for (const match of addresses) if (!match.contactId && !match.internal && match.companyId) add(match.companyId, `Email domain of ${match.address}`);
  const companies = [...why.keys()].filter((id) => ctx.company.has(id));
  const roleRecords: Array<{ recordId: string; roleCode: string }> = [];
  for (const companyId of companies) {
    for (const link of ctx.linksByCompany.get(companyId) || []) {
      add(link.recordId, `${ctx.listLabel('CRM_COMPANY_ROLE', link.roleCode)} record of ${ctx.nameOf(companyId)}`);
      roleRecords.push({ recordId: link.recordId, roleCode: link.roleCode });
    }
  }
  const asOf = book.asOf;
  const known = book.knowledge;
  for (const role of book.lists.CRM_COMPANY_ROLE || []) {
    const related = Array.isArray(role.metadata.related) ? (role.metadata.related as unknown[]).map(String) : [];
    const ids = roleRecords.filter((r) => r.roleCode === role.code).map((r) => r.recordId);
    if (!related.length || !ids.length) continue;
    for (const code of related) {
      const rows = await links(supabase, code, 'child_entity_id', ids, asOf, known).catch(() => []);
      for (const row of rows) add(row.parent_entity_id, `Linked to ${ctx.nameOf(roleRecords.find((r) => r.recordId === row.child_entity_id)?.recordId) || 'a role record'}`);
    }
  }

  const ids = [...why.keys()].slice(0, MAX_RECORDS);
  const crmIds = ids.filter((id) => ctx.company.has(id) || ctx.contact.has(id));
  const otherIds = ids.filter((id) => !crmIds.includes(id));
  const others = await loadEntities(supabase, otherIds);
  const names = await domainNames(supabase, [...new Set(['COMPANY', 'CONTACT', ...others.map((row) => row.domain_code || '')])].filter(Boolean));
  const byId = new Map(others.map((row) => [row.id, row]));
  // A role record's name: from the book's links when the entity read did not return it.
  const linkName = new Map(book.roleLinks.map((link) => [link.recordId, { name: link.recordName, domain: link.recordDomain }]));

  const out: EmailRecord[] = [];
  for (const id of ids) {
    const isCompany = ctx.company.has(id);
    const isContact = ctx.contact.has(id);
    const row = byId.get(id);
    const domainCode = isCompany ? 'COMPANY' : isContact ? 'CONTACT' : row?.domain_code || linkName.get(id)?.domain || '';
    const name = isCompany || isContact ? ctx.nameOf(id) : row?.entity_name || linkName.get(id)?.name || '';
    if (!name) continue;
    out.push({
      id, name, domainCode,
      domainName: names.get(domainCode) || domainCode,
      why: why.get(id) || [],
      tagged: tagged.has(id),
      href: isCompany ? `/s/crm?item=company:${id}` : isContact ? `/s/crm?item=contact:${id}` : recordHref(domainCode, id),
      card: isCompany || isContact ? recordCard(ctx, id) : null,
    });
  }
  // People first, then companies, then everything else; within each, the email's own first.
  const rank = (r: EmailRecord) => (r.domainCode === 'CONTACT' ? 0 : r.domainCode === 'COMPANY' ? 1 : r.tagged ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}

