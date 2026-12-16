'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { createCompany, createContact, decideStaged, makeCompanies, saveInternalDomains, type CrmStaged } from '../lib/data';
import { dayOf, fmtCount, fmtDay, fmtDays, fmtPct, fmtSigned, STATUS_LABEL } from '../lib/format';
import { companyDomainOf, domainFrom, matchCompany, nameFromDomain } from '../lib/company-match';
import { recordHref } from '../lib/routes';
import { coverageRows, coverageTotals, Ctx, STATUS_TONE, type CoverageRow, type Staleness } from '../lib/view';
import { bind, Count, Derived, Facts, Nil, Section, Spinner, Status, Table, Val } from './common';
import { listHow, staleHow } from './how';

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

export function CoverageTab({ ctx, onSelect }: { ctx: Ctx; onSelect: (item: string) => void }) {
  const host = useSurfaceHost();
  const [role, setRole] = host.useQueryParam('role');
  const [status, setStatus] = host.useQueryParam('status');
  const all = useMemo(() => coverageRows(ctx, role), [ctx, role]);
  const rows = status ? all.filter((r) => r.stale.status === status) : all;
  const t = coverageTotals(ctx, all);
  const countHow = (s: Staleness) => () => ({
    title: `${STATUS_LABEL[s]} companies`, value: fmtCount(all.filter((r) => r.stale.status === s).length),
    formula: 'Companies by days since their last touch against their cadence: current below three quarters of it, due soon from three quarters up to it, stale past it, never with no touch on record.',
    rows: all.filter((r) => r.stale.status === s).slice(0, 40).map((r) => ({ label: r.company.name, sub: r.stale.last ? `last touch ${fmtDay(dayOf(r.stale.last.at))}` : 'no touch on record', value: `${r.stale.days ?? '—'} / ${r.stale.cadence.days} days` })),
  });
  const touched = all.filter((r) => r.kpis.total90 > 0);
  return (
    <>
      <Facts items={[
        { label: 'Companies', value: <Count name="Companies" formula="Companies in the CRM with the role chosen, or every company." rows={all.map((r) => ({ label: r.company.name, value: ctx.roleLabels(r.company.id) }))} />, note: role ? ctx.listLabel('CRM_COMPANY_ROLE', role === '-' ? null : role) : 'all roles' },
        { label: 'Stale', value: <Derived name="Stale" how={countHow('STALE')}>{fmtCount(t.stale)}</Derived>, tone: t.stale ? 'dn' : null, note: t.staleTier1 ? `${t.staleTier1} in the first tier` : undefined },
        { label: 'Due soon', value: <Derived name="Due soon" how={countHow('DUE')}>{fmtCount(t.due)}</Derived> },
        { label: 'Never contacted', value: <Derived name="Never contacted" how={countHow('NEVER')}>{fmtCount(t.never)}</Derived> },
        { label: 'Touched in 90 days', value: <Derived name="Touched in 90 days" how={() => ({ title: 'Companies touched in the last 90 days', value: fmtCount(touched.length), formula: 'Companies with at least one email, meeting, call or note, with them or their people, in the 90 days to the As Of date.', rows: touched.slice(0, 40).map((r) => ({ label: r.company.name, value: `${r.kpis.total90} touches` })) })}>{fmtCount(t.touched90)}</Derived>, note: t.companies ? <Derived name="Share touched in 90 days" how={() => ({ title: 'Share of companies touched in 90 days', value: fmtPct(t.touched90 / t.companies), formula: 'Companies touched in the last 90 days over all companies shown.', rows: [{ label: 'Touched in 90 days', value: fmtCount(t.touched90) }, { label: 'Companies', value: fmtCount(t.companies) }] })}>{fmtPct(t.touched90 / t.companies)}</Derived> : undefined },
      ]} />
      <div className="x-toolbar">
        <label>Role
          <select value={role ?? ''} onChange={(e) => setRole(e.target.value || null)}>
            <option value="">All roles</option>
            {(ctx.book.lists.CRM_COMPANY_ROLE || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            <option value="-">No role yet</option>
          </select>
        </label>
        <label>Status
          <select value={status ?? ''} onChange={(e) => setStatus(e.target.value || null)}>
            <option value="">All</option>
            {(['STALE', 'NEVER', 'DUE', 'CURRENT'] as const).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
      </div>
      <Section title="Companies, worst first" aside={`${fmtCount(rows.length)} shown`}>
        <Table
          head={['Company', 'Roles', 'Tier', 'Last touch', 'Days / cadence', 'Status', '90 days', 'Trend', 'People touched']}
          numeric={[4, 6, 7, 8]}
          empty="No company matches."
          rows={rows.map((r) => coverageCells(ctx, r, onSelect))}
        />
      </Section>
    </>
  );
}

function coverageCells(ctx: Ctx, r: CoverageRow, onSelect: (item: string) => void) {
  const c = r.company;
  const how = () => staleHow(ctx, r.stale, c.id, c.name);
  const list = ctx.within(ctx.companyActivity(c.id).filter((i) => i.kind !== 'TASK'), 90);
  return [
    <span key="n" className="x-name">
      <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${c.id}`)}>{c.name}</button>
      {c.values.COMPANY_COVERAGE_OWNER && <small><Val id={c.id} domain="COMPANY" code="COMPANY_COVERAGE_OWNER" name="Coverage Owner" value={c.values.COMPANY_COVERAGE_OWNER} entityName={c.name} /></small>}
    </span>,
    r.roles.length ? <RolesHow ctx={ctx} companyId={c.id} /> : <Nil why="No role record linked and no Roles set" />,
    <Val key="t" id={c.id} domain="COMPANY" code="COMPANY_COVERAGE_TIER" name="Coverage Tier" value={c.values.COMPANY_COVERAGE_TIER} shown={ctx.listLabel('CRM_COVERAGE_TIER', c.values.COMPANY_COVERAGE_TIER)} entityName={c.name} />,
    r.stale.last ? <Derived name="Last touch" how={how}>{fmtDay(dayOf(r.stale.last.at))}</Derived> : <Derived name="Last touch" how={how}>never</Derived>,
    <Derived key="d" name="Days since" how={how}>{r.stale.days == null ? '—' : fmtCount(r.stale.days)} / {r.stale.cadence.days}</Derived>,
    <Derived key="s" name="Status" how={how}><span className={`da-st ${STATUS_TONE[r.stale.status]}`}>{STATUS_LABEL[r.stale.status]}</span></Derived>,
    <Derived key="k" name="Touches in 90 days" how={() => listHow(ctx, `${c.name}: touches in 90 days`, fmtCount(list.length), 'Emails, meetings, calls and notes with the company or anyone who is or was at it, in the 90 days to the As Of date.', list)}>{fmtCount(r.kpis.total90)}</Derived>,
    <Derived key="tr" name="Trend" how={() => ({ title: `${c.name}: trend`, value: fmtSigned(r.kpis.trend), formula: 'Touches in the last 90 days less touches in the 90 days before.', rows: [{ label: 'Last 90 days', value: fmtCount(r.kpis.total90) }, { label: 'The 90 days before', value: fmtCount(r.kpis.prior90) }] })}><span className={r.kpis.trend < 0 ? 'x-dn' : r.kpis.trend > 0 ? 'x-up' : undefined}>{fmtSigned(r.kpis.trend)}</span></Derived>,
    <Derived key="p" name="People touched" how={() => peopleHow(ctx, c.id)}>{r.kpis.activePeople ? `${r.kpis.peopleTouched90} of ${r.kpis.activePeople}` : '—'}</Derived>,
  ];
}

export function peopleHow(ctx: Ctx, companyId: string) {
  const k = ctx.companyKpis(companyId);
  const recent = ctx.within(ctx.companyActivity(companyId), 90);
  return {
    title: `${ctx.nameOf(companyId)}: people touched in 90 days`, value: `${k.peopleTouched90} of ${k.activePeople}`,
    formula: 'Of the people now at the company who can be contacted (not left, not do not contact), those who were on an email, meeting, call or note in the 90 days to the As Of date.',
    rows: ctx.activePeopleIds(companyId).map((id) => {
      const on = recent.filter((i) => i.parties.some((p) => p.entityId === id));
      return { label: ctx.nameOf(id), value: on.length ? `${on.length} touches` : 'none', bind: bind(id, 'CONTACT', 'CONTACT_STATUS', 'Status', ctx.nameOf(id)) };
    }),
  };
}

/** A company's roles; right-click for the role records behind them and its Roles. */
export function RolesHow({ ctx, companyId }: { ctx: Ctx; companyId: string }) {
  const links = ctx.linksByCompany.get(companyId) || [];
  const listed = ctx.company.get(companyId)?.values.COMPANY_ROLES;
  return (
    <Derived name="Roles" how={() => ({
      title: `${ctx.nameOf(companyId)}: roles`, value: ctx.roleLabels(companyId),
      formula: 'A company\'s roles come from the role records that point at it (an Issuer makes it a borrower, a Sponsor a sponsor, an Investor an investor) and from its Roles.',
      rows: [
        ...links.map((l) => ({ label: l.recordName, sub: `${ctx.listLabel('CRM_COMPANY_ROLE', l.roleCode)} record`, value: ctx.listLabel('CRM_COMPANY_ROLE', l.roleCode) })),
        ...(listed ? [{ label: 'Roles', value: listed.split(/[,;]\s*/).map((r) => ctx.listLabel('CRM_COMPANY_ROLE', r)).join(', '), bind: bind(companyId, 'COMPANY', 'COMPANY_ROLES', 'Roles', ctx.nameOf(companyId)) }] : []),
      ],
    })}>
      <span className="x-chips">{ctx.roles(companyId).map((r) => <span key={r} className="x-tag">{ctx.listLabel('CRM_COMPANY_ROLE', r)}</span>)}</span>
    </Derived>
  );
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export function ContactsTab({ ctx, editable, onSaved, onSelect }: { ctx: Ctx; editable: boolean; onSaved: () => void; onSelect: (item: string) => void }) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const term = q.trim().toLowerCase();
  const rows = ctx.book.contacts.filter((c) => !term || `${c.name} ${c.values.CONTACT_EMAIL || ''} ${ctx.nameOf(ctx.mainAffiliation(c.id)?.companyId)}`.toLowerCase().includes(term));
  const left = ctx.book.contacts.filter((c) => c.values.CONTACT_STATUS && c.values.CONTACT_STATUS !== 'ACTIVE');
  const loose = ctx.book.contacts.filter((c) => !ctx.mainAffiliation(c.id));
  return (
    <>
      <Facts items={[
        { label: 'People', value: <Count name="People" formula="Every person in the CRM." rows={ctx.book.contacts.map((c) => ({ label: c.name, value: ctx.nameOf(ctx.mainAffiliation(c.id)?.companyId) }))} /> },
        { label: 'Left or do not contact', value: <Count name="Left or do not contact" formula="People whose Status is Left or Do not contact." rows={left.map((c) => ({ label: c.name, value: ctx.listLabel('CRM_CONTACT_STATUS', c.values.CONTACT_STATUS) }))} /> },
        { label: 'With no company', value: <Count name="With no company" formula="People with no current affiliation to a company." rows={loose.map((c) => ({ label: c.name, value: c.values.CONTACT_EMAIL || '' }))} /> },
        { label: 'Staged to review', value: <Count name="Staged to review" formula="Addresses on logged emails and meetings that match nobody, waiting for a decision." rows={ctx.book.staged.filter((s) => s.status === 'OPEN').map((s) => ({ label: s.address, value: `${s.seen} seen` }))} /> },
      ]} />
      <div className="x-toolbar">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a person, email or company" aria-label="Find a person" />
        {editable && <button className="btn btn-sm btn-primary x-push" onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : 'Add a contact'}</button>}
      </div>
      {adding && <ContactForm ctx={ctx} companyId={null} onDone={() => { setAdding(false); onSaved(); }} />}
      <Section title="Contacts" aside={`${fmtCount(rows.length)} shown`}>
        <Table
          head={['Name', 'Company', 'Role', 'Title', 'Email', 'Phone', 'Last touch', 'Status']}
          empty="Nobody matches."
          rows={rows.map((c) => {
            const a = ctx.mainAffiliation(c.id);
            const s = ctx.contactStale(c.id);
            return [
              <button key="n" type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${c.id}`)}>{c.name}</button>,
              a?.companyId ? <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${a.companyId}`)}>{ctx.nameOf(a.companyId)}</button> : <Nil why="No affiliation" />,
              <Val key="r" id={a?.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_ROLE" name="Role" value={a?.values.CRM_AFF_ROLE} shown={ctx.listLabel('CRM_CONTACT_ROLE', a?.values.CRM_AFF_ROLE)} entityName={a?.name} />,
              <Val key="t" id={a?.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_TITLE" name="Title" value={a?.values.CRM_AFF_TITLE} entityName={a?.name} />,
              <Val key="e" id={c.id} domain="CONTACT" code="CONTACT_EMAIL" name="Email" value={c.values.CONTACT_EMAIL} entityName={c.name} />,
              c.values.CONTACT_PHONE_WORK
                ? <Val key="p" id={c.id} domain="CONTACT" code="CONTACT_PHONE_WORK" name="Work Phone" value={c.values.CONTACT_PHONE_WORK} entityName={c.name} />
                : <Val key="m" id={c.id} domain="CONTACT" code="CONTACT_PHONE_MOBILE" name="Mobile" value={c.values.CONTACT_PHONE_MOBILE} entityName={c.name} />,
              <Derived key="l" name="Last touch" how={() => staleHow(ctx, s, a?.companyId ?? null, c.name)}>{s.last ? `${fmtDay(dayOf(s.last.at))} · ${fmtDays(s.days)}` : 'never'}</Derived>,
              <Status key="s" text={ctx.listLabel('CRM_CONTACT_STATUS', c.values.CONTACT_STATUS || 'ACTIVE')} tone={!c.values.CONTACT_STATUS || c.values.CONTACT_STATUS === 'ACTIVE' ? 'ok' : 'na'} target={c.values.CONTACT_STATUS ? bind(c.id, 'CONTACT', 'CONTACT_STATUS', 'Status', c.name) : null} />,
            ];
          })}
        />
      </Section>
    </>
  );
}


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
async function resolveCompany(host: ReturnType<typeof useSurfaceHost>, c: CompanyChoice): Promise<{ id: string | null; error: string | null }> {
  if (c.companyId || !c.newName) return { id: c.companyId || null, error: null };
  const site = domainFrom(c.newWebsite);
  const r = await createCompany(host, {
    name: c.newName,
    values: { COMPANY_WEBSITE: c.newWebsite, COMPANY_EMAIL_DOMAINS: site, COMPANY_ROLES: '', COMPANY_STATUS: 'ACTIVE' },
  });
  return r.error || !r.data ? { id: null, error: r.error || 'The company could not be added.' } : { id: r.data, error: null };
}

type CompanyChoiceState = ReturnType<typeof useCompanyChoice>;

function CompanyPick({ ctx, st, label = 'Company', noneLabel = 'No company' }: { ctx: Ctx; st: CompanyChoiceState; label?: string; noneLabel?: string }) {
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

function CompanyMatchNote({ st }: { st: CompanyChoiceState }) {
  if (st.adding) return <span className="x-note">{st.domain ? `No company has ${st.domain} as its website or email domain. The new company is saved with it, so later addresses there match.` : 'The new company is made when the contact is saved.'}</span>;
  if (st.match && st.companyId === st.match.id) return <span className="x-note">Matched {st.match.name} by {st.domain}.</span>;
  if (st.domain && !st.match) return <span className="x-note">No company has {st.domain} as its website or email domain.</span>;
  return null;
}

/** A new person, with their affiliation to the company given or chosen. */
export function ContactForm({ ctx, companyId, onDone, title = 'Add a contact', start }: {
  ctx: Ctx; companyId: string | null; onDone: () => void; title?: string; start?: { firstName?: string; lastName?: string; email?: string };
}) {
  const host = useSurfaceHost();
  const [f, setF] = useState({ firstName: start?.firstName ?? '', lastName: start?.lastName ?? '', email: start?.email ?? '', phoneWork: '', phoneMobile: '', role: '', title: '' });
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
// Staged contacts
// ---------------------------------------------------------------------------

const STAGED_LABEL: Record<string, string> = { APPROVED: 'Approved', MERGED: 'Merged', DISMISSED: 'Dismissed' };

export function StagedTab({ ctx, editable, onSaved, onSelect }: { ctx: Ctx; editable: boolean; onSaved: () => void; onSelect: (item: string) => void }) {
  const open = ctx.book.staged.filter((s) => s.status === 'OPEN');
  const decided = ctx.book.staged.filter((s) => s.status !== 'OPEN');
  const [done, setDone] = useState<string | null>(null);
  return (
    <>
      <Facts items={[
        { label: 'To review', value: <Count name="To review" formula="Staged addresses with no decision yet." rows={open.map((s) => ({ label: s.address, value: `${s.seen} seen` }))} />, tone: open.length ? 'dn' : null },
        { label: 'With a company guess', value: <Count name="With a company guess" formula="Staged addresses whose email domain matches a company's Email Domains." rows={open.filter((s) => s.companyId).map((s) => ({ label: s.address, value: s.companyName || '' }))} /> },
        { label: 'Decided', value: <Count name="Decided" formula="Staged addresses approved as new people, merged into someone or dismissed." rows={decided.map((s) => ({ label: s.address, value: STAGED_LABEL[s.status] ?? s.status }))} /> },
      ]} />
      {done && <div className="x-ok" role="status">{done}</div>}
      <Section title="Addresses to review" aside="Seen on emails, held by no contact">
        {open.length
          ? <ul className="x-acts-list">{open.map((s) => <StagedRow key={s.id} ctx={ctx} row={s} editable={editable} onDone={(text) => { setDone(text); onSaved(); }} />)}</ul>
          : <p className="x-empty">Nothing to review. An address on a published email that no contact holds is listed here.</p>}
      </Section>
      <Section title="Decided" aside="The last 90 days">
        <Table
          head={['Address', 'Decision', 'Contact', 'When', 'Note']}
          empty="Nothing decided in the last 90 days."
          rows={decided.map((s) => [
            s.address,
            <span key="d" className={`da-st ${s.status === 'DISMISSED' ? 'na' : 'ok'}`}>{s.status === 'APPROVED' ? 'New contact' : s.status === 'MERGED' ? 'Merged' : 'Dismissed'}</span>,
            s.contactId ? <button key="c" type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${s.contactId}`)}>{ctx.nameOf(s.contactId) || 'Contact'}</button> : <Nil />,
            fmtDay(dayOf(s.decidedAt)),
            s.note || <Nil />,
          ])}
        />
      </Section>
    </>
  );
}

function StagedRow({ ctx, row, editable, onDone }: { ctx: Ctx; row: CrmStaged; editable: boolean; onDone: (text: string) => void }) {
  const host = useSurfaceHost();
  const [mode, setMode] = useState<'' | 'approve' | 'merge'>('');
  const [first, setFirst] = useState(row.firstName ?? '');
  const [last, setLast] = useState(row.lastName ?? '');
  const co = useCompanyChoice(ctx, row.address, row.companyId ?? '');
  const [role, setRole] = useState('');
  const [title, setTitle] = useState('');
  const [contactId, setContactId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decide = async (action: string) => {
    setBusy(true); setError(null);
    let companyId: string | null = null;
    if (action === 'APPROVE') {
      const made = await resolveCompany(host, co.choice);
      if (made.error) { setBusy(false); setError(made.error); return; }
      companyId = made.id;
    }
    const r = await decideStaged(host, {
      id: row.id, action, contactId: action === 'MERGE' ? contactId || null : null,
      contact: action === 'APPROVE' ? { firstName: first, lastName: last, companyId, role: role || null, title: title || null } : null,
    });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    const linked = r.data?.interactionsLinked ?? 0;
    onDone(action === 'DISMISS' ? `${row.address} dismissed; it will not be staged again.` : `${row.address} ${action === 'APPROVE' ? 'is a new contact' : 'was merged'}; ${linked} email${linked === 1 ? '' : 's'} now count for them.`);
  };
  const guess = row.companyId ? ctx.nameOf(row.companyId) : row.companyName;
  return (
    <li className="x-act">
      <div className="x-acthead">
        <span className="x-when">{fmtDay(dayOf(row.lastSeenAt))}</span>
        <span><span className="x-tag">seen {row.seen}×</span></span>
        <span className="x-subj"><b>{row.name || row.address}</b><small>{row.name ? row.address : ''}{guess ? ` · ${guess}?` : ''}{row.lastSubject ? ` · last: ${row.lastSubject}` : ''}</small></span>
        {editable && (
          <span className="x-inline">
            <button className="btn btn-sm" disabled={busy} onClick={() => setMode(mode === 'approve' ? '' : 'approve')}>Approve</button>
            <button className="btn btn-sm" disabled={busy} onClick={() => setMode(mode === 'merge' ? '' : 'merge')}>Merge</button>
            <button className="btn btn-sm" disabled={busy} onClick={() => void decide('DISMISS')}>Dismiss</button>
          </span>
        )}
      </div>
      {mode && (
        <div className="x-detail">
          {mode === 'approve' ? (
            <div className="x-inline">
              <input aria-label="First name" placeholder="First name" value={first} onChange={(e) => setFirst(e.target.value)} />
              <input aria-label="Last name" placeholder="Last name" value={last} onChange={(e) => setLast(e.target.value)} />
              <CompanyPick ctx={ctx} st={co} />
              <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="">Role…</option>
                {(ctx.book.lists.CRM_CONTACT_ROLE || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
              <input aria-label="Title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
              <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void decide('APPROVE')}>{busy ? <><Spinner />Creating…</> : 'Create contact'}</button>
              <CompanyMatchNote st={co} />
            </div>
          ) : (
            <div className="x-inline">
              <select aria-label="Contact to merge into" value={contactId} onChange={(e) => setContactId(e.target.value)}>
                <option value="">The contact it belongs to…</option>
                {ctx.book.contacts.map((c) => <option key={c.id} value={c.id}>{c.name}{c.values.CONTACT_EMAIL ? ` (${c.values.CONTACT_EMAIL})` : ''}</option>)}
              </select>
              <button className="btn btn-sm btn-primary" disabled={busy || !contactId} onClick={() => void decide('MERGE')}>{busy ? <><Spinner />Merging…</> : 'Merge'}</button>
            </div>
          )}
          {error && <div className="x-error" role="alert">{error}</div>}
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export function SetupTab({ ctx, editable, onSaved }: { ctx: Ctx; editable: boolean; onSaved: () => void }) {
  const host = useSurfaceHost();
  const roles = (ctx.book.lists.CRM_COMPANY_ROLE || []).filter((r) => (ctx.book.unlinked[r.code] || []).length);
  const [role, setRole] = useState(roles[0]?.code ?? '');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [domains, setDomains] = useState(ctx.book.internalDomains.join(', '));
  const records = ctx.book.unlinked[role] || [];
  const total = Object.values(ctx.book.unlinked).reduce((n, l) => n + l.length, 0);
  const flip = (id: string) => setPicked((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; });
  const make = async () => {
    setBusy(true); setError(null); setMessage(null);
    const r = await makeCompanies(host, [...picked]);
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    setPicked(new Set());
    setMessage(`${r.data?.created ?? 0} companies made, ${r.data?.linked ?? 0} records linked.`);
    onSaved();
  };
  const saveDomains = async () => {
    setBusy(true); setError(null); setMessage(null);
    const r = await saveInternalDomains(host, domains.split(/[,;\s]+/).map((d) => d.trim()).filter(Boolean));
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    setMessage('Domains saved.');
    onSaved();
  };
  return (
    <>
      <Facts items={[
        { label: 'Companies', value: <Count name="Companies" formula="Every company in the CRM." rows={ctx.book.companies.map((c) => ({ label: c.name, value: ctx.roleLabels(c.id) }))} /> },
        { label: 'Role records with no company', value: <Count name="Role records with no company" formula="Issuers, sponsors, investors and other role records that point at no company yet." rows={Object.entries(ctx.book.unlinked).flatMap(([code, list]) => list.map((r) => ({ label: r.name, value: ctx.listLabel('CRM_COMPANY_ROLE', code) })))} />, tone: total ? 'dn' : null },
        { label: 'Our email domains', value: <Count name="Our email domains" formula="Domains that mark an address as one of our own people." rows={ctx.book.internalDomains.map((d) => ({ label: d }))} /> },
      ]} />
      {message && <div className="x-ok" role="status">{message}</div>}
      {error && <div className="x-error" role="alert">{error}</div>}
      <Section title="Role records with no company" aside="One company per firm">
        {roles.length ? (
          <>
            <div className="x-toolbar x-pad">
              <label>Role
                <select value={role} onChange={(e) => { setRole(e.target.value); setPicked(new Set()); }}>
                  {roles.map((r) => <option key={r.code} value={r.code}>{r.label} ({ctx.book.unlinked[r.code].length})</option>)}
                </select>
              </label>
              {editable && <button className="btn btn-sm" onClick={() => setPicked(new Set(records.map((r) => r.id)))}>Select all</button>}
              {editable && <button className="btn btn-sm btn-primary x-push" disabled={busy || !picked.size} onClick={() => void make()}>{busy ? <><Spinner />Making…</> : `Make companies (${picked.size})`}</button>}
            </div>
            <ul className="x-reclist">
              {records.map((r) => (
                <li key={r.id}>
                  <label>
                    {editable && <input type="checkbox" checked={picked.has(r.id)} onChange={() => flip(r.id)} />}
                    <a className="x-rec" href={host.href(recordHref(r.domain, r.id))}>{r.name}</a>
                  </label>
                </li>
              ))}
            </ul>
          </>
        ) : <p className="x-empty">Every borrower, sponsor, investor, lender, counterparty and custodian record has its company.</p>}
      </Section>
      <Section title="Our email domains" aside="Never staged; counted as our side">
        <div className="x-toolbar x-pad">
          <input aria-label="Our email domains" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="ourfirm.com, ourfirm.co.uk" disabled={!editable} />
          {editable && <button className="btn btn-sm" disabled={busy} onClick={() => void saveDomains()}>Save domains</button>}
        </div>
      </Section>
      {editable && <CompanyForm ctx={ctx} onDone={onSaved} />}
    </>
  );
}

function CompanyForm({ ctx, onDone }: { ctx: Ctx; onDone: () => void }) {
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

