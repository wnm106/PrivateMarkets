'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { createCompany, createContact, saveInteraction, setCompany, tagInteraction } from '../lib/data';
import { companyDomainOf, domainFrom, matchCompany, nameFromDomain } from '../lib/company-match';
import { KIND_LABEL } from '../lib/format';
import { Ctx, type CompanyRow } from '../lib/view';
import { Section, Spinner } from './common';

// ---------------------------------------------------------------------------
// Company choice with inline add
// ---------------------------------------------------------------------------

const NEW_COMPANY = '__new';

export interface CompanyChoice { companyId: string; newName: string; newWebsite: string }

/**
 * Which company a new person belongs to. The email's domain (never a mailbox provider's) is matched against each
 * company's Email Domains and Website and that company is chosen for you until you choose another; with no match
 * the person can add the company in place, named and with its website, and it is made when the person is saved.
 */
export function useCompanyChoice(ctx: Ctx, email: string, initialId: string) {
  const domain = companyDomainOf(email);
  const match = useMemo(() => matchCompany(ctx.book.companies, domain), [ctx.book.companies, domain]);
  const [picked, setPicked] = useState<string | null>(initialId || null);
  const [newName, setNewName] = useState('');
  const [newWebsite, setNewWebsite] = useState('');
  const [touched, setTouched] = useState({ name: false, site: false });
  const companyId = picked ?? match?.id ?? '';
  const adding = companyId === NEW_COMPANY;
  const name = touched.name ? newName : newName || nameFromDomain(domain);
  const website = touched.site ? newWebsite : newWebsite || domain;
  const choice: CompanyChoice = { companyId: adding ? '' : companyId, newName: adding ? name.trim() : '', newWebsite: adding ? website.trim() : '' };
  return {
    choice, adding, domain, match, companyId, name, website,
    pick: (id: string) => setPicked(id),
    setName: (v: string) => { setNewName(v); setTouched((t) => ({ ...t, name: true })); },
    setWebsite: (v: string) => { setNewWebsite(v); setTouched((t) => ({ ...t, site: true })); },
  };
}

/** Makes the company a choice names, when it is a new one, and gives back the id to attach the person to. */
export async function resolveCompany(host: ReturnType<typeof useSurfaceHost>, c: CompanyChoice): Promise<{ id: string | null; error: string | null }> {
  if (c.companyId || !c.newName) return { id: c.companyId || null, error: null };
  const site = domainFrom(c.newWebsite);
  const r = await createCompany(host, {
    name: c.newName,
    values: { COMPANY_WEBSITE: c.newWebsite, COMPANY_EMAIL_DOMAINS: site, COMPANY_ROLES: '', COMPANY_STATUS: 'ACTIVE' },
  });
  return r.error || !r.data ? { id: null, error: r.error || 'The company could not be added.' } : { id: r.data, error: null };
}

type CompanyChoiceState = ReturnType<typeof useCompanyChoice>;

export function CompanyPick({ ctx, st, label = 'Company', noneLabel = 'No company' }: { ctx: Ctx; st: CompanyChoiceState; label?: string; noneLabel?: string }) {
  return (
    <>
      <select aria-label={label} value={st.companyId} onChange={(e) => st.pick(e.target.value)}>
        <option value="">{noneLabel}</option>
        <option value={NEW_COMPANY}>Add a new company…</option>
        {ctx.book.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      {st.adding && (
        <>
          <input aria-label="New company name" placeholder="New company name" value={st.name} onChange={(e) => st.setName(e.target.value)} />
          <input aria-label="New company website" placeholder="Website, e.g. theirfirm.com" value={st.website} onChange={(e) => st.setWebsite(e.target.value)} />
        </>
      )}
    </>
  );
}

export function CompanyMatchNote({ st }: { st: CompanyChoiceState }) {
  if (st.adding) return <span className="x-note">{st.domain ? `No company has ${st.domain} as its website or email domain. The new company is saved with it, so later addresses there match.` : 'The new company is made when the contact is saved.'}</span>;
  if (st.match && st.companyId === st.match.id) return <span className="x-note">Matched {st.match.name} by {st.domain}.</span>;
  if (st.domain && !st.match) return <span className="x-note">No company has {st.domain} as its website or email domain.</span>;
  return null;
}

/** A new person, with their affiliation to the company given or chosen. */
export function ContactForm({ ctx, companyId, onDone, title = 'Add a contact', start }: {
  ctx: Ctx; companyId: string | null; onDone: () => void; title?: string; start?: { firstName?: string; lastName?: string; email?: string; role?: string; title?: string };
}) {
  const host = useSurfaceHost();
  const [f, setF] = useState({ firstName: start?.firstName ?? '', lastName: start?.lastName ?? '', email: start?.email ?? '', phoneWork: '', phoneMobile: '', role: start?.role ?? '', title: start?.title ?? '' });
  const co = useCompanyChoice(ctx, f.email, companyId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const save = async () => {
    if (!f.firstName.trim() && !f.lastName.trim()) { setError('Give a first or last name.'); return; }
    setBusy(true); setError(null);
    const made = companyId ? { id: companyId, error: null } : await resolveCompany(host, co.choice);
    if (made.error) { setBusy(false); setError(made.error); return; }
    const r = await createContact(host, { ...f, companyId: made.id, role: f.role || null, title: f.title || null });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onDone();
  };
  return (
    <Section title={title}>
      <div className="x-formgrid">
        <label>First name<input value={f.firstName} onChange={set('firstName')} /></label>
        <label>Last name<input value={f.lastName} onChange={set('lastName')} /></label>
        <label>Email<input type="email" value={f.email} onChange={set('email')} /></label>
        <label>Work phone<input value={f.phoneWork} onChange={set('phoneWork')} /></label>
        <label>Mobile<input value={f.phoneMobile} onChange={set('phoneMobile')} /></label>
        {!companyId && (
          <div className="x-wide">
            <span className="x-label">Company</span>
            <div className="x-inline"><CompanyPick ctx={ctx} st={co} noneLabel="None yet" /></div>
            <CompanyMatchNote st={co} />
          </div>
        )}
        <label>Role
          <select value={f.role} onChange={set('role')}>
            <option value="">Choose…</option>
            {(ctx.book.lists.CRM_CONTACT_ROLE || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </select>
        </label>
        <label>Title<input value={f.title} onChange={set('title')} placeholder="As the company gives it" /></label>
      </div>
      {error && <div className="x-error" role="alert">{error}</div>}
      <div className="x-acts">
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>{busy ? <><Spinner />Adding…</> : companyId ? 'Add person' : 'Add contact'}</button>
        <button className="btn btn-sm" disabled={busy} onClick={onDone}>Cancel</button>
      </div>
    </Section>
  );
}


// ---------------------------------------------------------------------------
// Tier and owner in place
// ---------------------------------------------------------------------------

/** Sets a company's tier or owner in place; the book is read again so every count follows. */
export function SetCompanyValue({ ctx, row, code, onSaved, label }: { ctx: Ctx; row: CompanyRow; code: 'COMPANY_COVERAGE_TIER' | 'COMPANY_COVERAGE_OWNER'; onSaved: () => void; label: string }) {
  const host = useSurfaceHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = code === 'COMPANY_COVERAGE_TIER'
    ? (ctx.book.lists.CRM_COVERAGE_TIER || []).map((t) => ({ value: t.code, label: t.label }))
    : ctx.team.filter((t) => t.member).map((t) => ({ value: t.email || t.name, label: t.name }));
  const save = async (value: string) => {
    if (!value) return;
    setBusy(true); setError(null);
    const r = await setCompany(host, row.company.id, { [code]: value }, `${label} set in the CRM`);
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onSaved();
  };
  return (
    <span className="x-inline">
      <select aria-label={`${label} for ${row.company.name}`} className="x-setsel" disabled={busy} value="" onChange={(e) => void save(e.target.value)}>
        <option value="">{busy ? 'Saving…' : `Set ${label.toLowerCase()}…`}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {error && <span className="x-dn" role="alert" title={error}>Not saved</span>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Logging a touch
// ---------------------------------------------------------------------------

const TOUCH_FORM_KINDS = ['CALL', 'MEETING', 'EMAIL', 'NOTE'] as const;
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Log a touch with a company (spec 7.1): kind, the person it was with, a deal or raise tag and a
 * note. Dated today and credited to the company's owner, else whoever saves it; the company's
 * clock starts again once the book is read again.
 */
export function LogTouchForm({ ctx, companyId, contactId, onDone, title }: { ctx: Ctx; companyId: string; contactId?: string | null; onDone: (saved: boolean) => void; title?: string }) {
  const host = useSurfaceHost();
  const row = ctx.row(companyId);
  const people = row.people.filter((p) => p.active);
  const [kind, setKind] = useState<string>('CALL');
  const [person, setPerson] = useState(contactId ?? row.primary?.id ?? '');
  const tagOptions = useMemo(() => [
    ...row.liveDeals.map((d) => ({ id: d.id, label: `Deal: ${d.name}` })),
    ...(ctx.book.raiseInvestors || []).filter((i) => i.companyId === companyId && i.raiseId && ctx.raise.has(i.raiseId) && !ctx.raiseDone(ctx.raise.get(i.raiseId) as never)).map((i) => ({ id: i.raiseId as string, label: `Raise: ${ctx.nameOf(i.raiseId)}` })),
  ], [ctx, companyId, row]);
  const [tag, setTag] = useState(tagOptions[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setError(null);
    const parties = [{ entityId: companyId, role: 'TAGGED' }, ...(person ? [{ entityId: person, role: kind === 'MEETING' ? 'ATTENDEE' : 'TAGGED' }] : []), ...(tag ? [{ entityId: tag, role: 'TAGGED' }] : [])];
    const subject = note.trim().split('\n')[0].slice(0, 120) || `${KIND_LABEL[kind]} with ${person ? ctx.nameOf(person) : row.company.name}`;
    const r = await saveInteraction(host, {
      kind, subject, occurredAt: new Date().toISOString(), bodyText: note.trim() || null, parties,
      direction: kind === 'EMAIL' ? 'OUTBOUND' : null, teamMember: row.owner?.email || row.owner?.name || null,
    });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    setNote('');
    onDone(true);
  };
  return (
    <Section title={title ?? `Log a touch with ${row.company.name}`}>
      <div className="x-formgrid">
        <div className="x-wide">
          <span className="x-label">Kind</span>
          <div className="x-pills" role="radiogroup" aria-label="Kind">
            {TOUCH_FORM_KINDS.map((k) => <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>)}
          </div>
        </div>
        <label>Person
          <select value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Nobody in particular</option>
            {people.map((p) => <option key={p.id} value={p.id}>{ctx.nameOf(p.id)}{p.title ? `, ${p.title}` : ''}</option>)}
          </select>
        </label>
        <label>Tag
          <select value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">No deal or campaign</option>
            {tagOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
        <label className="x-wide">Note<textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was said and what happens next" /></label>
      </div>
      {error && <div className="x-error" role="alert">{error}</div>}
      <div className="x-acts">
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>{busy ? <><Spinner />Saving…</> : 'Log touch'}</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => onDone(false)}>Cancel</button>
      </div>
    </Section>
  );
}

/** Add or take off a deal or raise tag on one interaction. */
export async function retag(host: ReturnType<typeof useSurfaceHost>, id: string, add: string[], remove: string[]) {
  return tagInteraction(host, id, add, remove);
}

// ---------------------------------------------------------------------------
// A new company
// ---------------------------------------------------------------------------

export function CompanyForm({ ctx, onDone }: { ctx: Ctx; onDone: () => void }) {
  const host = useSurfaceHost();
  const plain = (ctx.book.lists.CRM_COMPANY_ROLE || []).filter((r) => !r.metadata.link);
  const [name, setName] = useState('');
  const [roles, setRoles] = useState<Set<string>>(new Set());
  const [tier, setTier] = useState('');
  const [website, setWebsite] = useState('');
  const [emailDomains, setEmailDomains] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const save = async () => {
    if (!name.trim()) { setError('Give the company a name.'); return; }
    setBusy(true); setError(null);
    const r = await createCompany(host, {
      name: name.trim(),
      values: { COMPANY_ROLES: [...roles].join(','), COMPANY_COVERAGE_TIER: tier, COMPANY_WEBSITE: website.trim(), COMPANY_EMAIL_DOMAINS: emailDomains.trim(), COMPANY_STATUS: roles.has('PROSPECT') ? 'PROSPECT' : 'ACTIVE' },
    });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    setMade(name.trim()); setName(''); setRoles(new Set()); setTier(''); setWebsite(''); setEmailDomains('');
    onDone();
  };
  return (
    <Section title="Add a company">
      {made && <div className="x-ok" role="status">{made} added.</div>}
      <div className="x-formgrid">
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Coverage tier
          <select value={tier} onChange={(e) => setTier(e.target.value)}>
            <option value="">None</option>
            {(ctx.book.lists.CRM_COVERAGE_TIER || []).map((t) => <option key={t.code} value={t.code}>{t.label} (every {String(t.metadata.cadence_days ?? '—')} days)</option>)}
          </select>
        </label>
        <label>Website<input value={website} onChange={(e) => setWebsite(e.target.value)} /></label>
        <label>Email domains<input value={emailDomains} onChange={(e) => setEmailDomains(e.target.value)} placeholder="theirfirm.com" /></label>
        <div className="x-wide">
          <span className="x-label">Roles</span>
          <div className="x-pick">
            {plain.map((r) => <label key={r.code}><input type="checkbox" checked={roles.has(r.code)} onChange={() => setRoles((s) => { const n = new Set(s); if (!n.delete(r.code)) n.add(r.code); return n; })} />{r.label}</label>)}
          </div>
          <span className="x-note">A borrower, sponsor, investor or lender gets its role from its own record: link it from Setup or the record.</span>
        </div>
      </div>
      {error && <div className="x-error" role="alert">{error}</div>}
      <div className="x-acts"><button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>{busy ? <><Spinner />Adding…</> : 'Add company'}</button></div>
    </Section>
  );
}

