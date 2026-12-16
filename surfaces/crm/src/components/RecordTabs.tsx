'use client';

import { useState, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { createAffiliation, linkRoleRecords } from '../lib/data';
import { dayOf, fmtCount, fmtDay, fmtDays, fmtPct, fmtSigned, KIND_LABEL, STATUS_LABEL } from '../lib/format';
import { recordHref } from '../lib/routes';
import { cadenceText, Ctx, STATUS_TONE, type Kpis, type StaleView } from '../lib/view';
import { bind, Derived, Facts, Nil, Section, Spinner, Status, Table, Val } from './common';
import { listHow, staleHow } from './how';
import { ContactForm, peopleHow, RolesHow } from './FirmTabs';

function StaleFacts({ ctx, s, companyId, whose }: { ctx: Ctx; s: StaleView; companyId: string | null; whose: string }) {
  const how = () => staleHow(ctx, s, companyId, whose);
  return (
    <Facts items={[
      { label: 'Status', value: <Derived name="Status" how={how}><span className={`da-st ${STATUS_TONE[s.status]}`}>{STATUS_LABEL[s.status]}</span></Derived> },
      { label: 'Last touch', value: <Derived name="Last touch" how={how}>{s.last ? fmtDay(dayOf(s.last.at)) : 'never'}</Derived>, note: s.last ? `${KIND_LABEL[s.last.kind] ?? s.last.kind} with ${ctx.nameOf(s.last.viaId)}` : undefined },
      { label: 'Days since', value: <Derived name="Days since" how={how}>{s.days == null ? '—' : fmtCount(s.days)}</Derived>, tone: s.status === 'STALE' ? 'dn' : null },
      { label: 'Cadence', value: <Derived name="Cadence" how={how}>{`${s.cadence.days} days`}</Derived>, note: cadenceText(s.cadence, ctx).replace(/^every \d+ days /, '') },
    ]} />
  );
}

function KpiSection({ ctx, k, list, whose, companyId }: { ctx: Ctx; k: Kpis; list: ReturnType<Ctx['companyActivity']>; whose: string; companyId: string | null }) {
  const w90 = ctx.within(list.filter((i) => i.kind !== 'TASK'), 90);
  const kind = (code: string) => w90.filter((i) => i.kind === code);
  const fig = (name: string, value: string, formula: string, rows: typeof list) => <Derived name={name} how={() => listHow(ctx, `${whose}: ${name.toLowerCase()}`, value, formula, rows)}>{value}</Derived>;
  const inbound = w90.filter((i) => i.kind === 'EMAIL' && i.direction === 'INBOUND');
  const outbound = w90.filter((i) => i.kind === 'EMAIL' && i.direction === 'OUTBOUND');
  const rows: Array<[string, ReactNode, string]> = [
    ['Touches, last 90 days', fig('Touches in 90 days', fmtCount(k.total90), 'Emails, meetings, calls and notes in the 90 days to the As Of date.', w90), `${k.last90.EMAIL} emails · ${k.last90.MEETING} meetings · ${k.last90.CALL} calls · ${k.last90.NOTE} notes`],
    ['Trend', <Derived key="t" name="Trend" how={() => ({ title: `${whose}: trend`, value: fmtSigned(k.trend), formula: 'Touches in the last 90 days less touches in the 90 days before.', rows: [{ label: 'Last 90 days', value: fmtCount(k.total90) }, { label: 'The 90 days before', value: fmtCount(k.prior90) }] })}><span className={k.trend < 0 ? 'x-dn' : k.trend > 0 ? 'x-up' : undefined}>{fmtSigned(k.trend)}</span></Derived>, `against ${k.prior90} in the 90 days before`],
    ['Touches, last 365 days', fig('Touches in 365 days', fmtCount(k.total365), 'Emails, meetings, calls and notes in the 365 days to the As Of date.', ctx.within(list.filter((i) => i.kind !== 'TASK'), 365)), `${k.meetings365} meetings`],
    ['Emails in and out, 90 days', <span key="io">{fig('Inbound emails', fmtCount(k.inbound90), 'Emails from them in the last 90 days.', inbound)} in · {fig('Outbound emails', fmtCount(k.outbound90), 'Emails from us in the last 90 days.', outbound)} out</span>, 'from them, from us'],
    ['Meetings, 90 days', fig('Meetings in 90 days', fmtCount(kind('MEETING').length), 'Meetings in the last 90 days.', kind('MEETING')), ''],
    ['Our people engaged, 90 days', <Derived key="o" name="Our people engaged" how={() => ({ title: `${whose}: our people engaged`, value: fmtCount(k.ourPeople90), formula: 'Our own people in its touches in the last 90 days: who saved each one, and our addresses on emails.', rows: [...new Set(w90.flatMap((i) => i.parties.filter((p) => p.internal).map((p) => p.name || p.address || '')))].filter(Boolean).map((n) => ({ label: n, value: 'on emails' })) })}>{fmtCount(k.ourPeople90)}</Derived>, ''],
    ['Open tasks', fig('Open tasks', fmtCount(k.openTasks), 'Tasks with no done date.', list.filter((i) => i.kind === 'TASK' && !i.doneAt)), k.nextTaskDue ? `next due ${fmtDay(k.nextTaskDue)}` : ''],
  ];
  if (companyId) rows.splice(4, 0, ['People touched, 90 days', <Derived key="p" name="People touched" how={() => peopleHow(ctx, companyId)}>{k.activePeople ? `${k.peopleTouched90} of ${k.activePeople}` : '—'}</Derived>, k.coverage == null ? 'nobody there yet' : `${fmtPct(k.coverage)} coverage`]);
  return (
    <Section title="Interactions" aside={`to ${fmtDay(ctx.asOf)}`}>
      <dl className="x-kv">
        {rows.map(([a, b, c]) => [<dt key={`${a}-t`}>{a}</dt>, <dd key={`${a}-d`}><b>{b}</b>{c && <small className="x-sub">{c}</small>}</dd>])}
      </dl>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Company: Overview
// ---------------------------------------------------------------------------

export function OverviewTab({ ctx, companyId, editable, onSaved }: { ctx: Ctx; companyId: string; editable: boolean; onSaved: () => void }) {
  const host = useSurfaceHost();
  const c = ctx.company.get(companyId);
  const [linkRole, setLinkRole] = useState('');
  const [linkId, setLinkId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!c) return null;
  const v = c.values;
  const s = ctx.companyStale(companyId);
  const k = ctx.companyKpis(companyId);
  const links = ctx.linksByCompany.get(companyId) || [];
  const val = (code: string, name: string, shown?: string) => <Val id={c.id} domain="COMPANY" code={code} name={name} value={v[code]} shown={shown} entityName={c.name} />;
  const unlinkedRoles = (ctx.book.lists.CRM_COMPANY_ROLE || []).filter((r) => (ctx.book.unlinked[r.code] || []).length);
  const link = async () => {
    if (!linkId) return;
    setBusy(true); setError(null);
    const r = await linkRoleRecords(host, companyId, [linkId]);
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    setLinkId('');
    onSaved();
  };
  return (
    <>
      <StaleFacts ctx={ctx} s={s} companyId={companyId} whose={c.name} />
      <div className="x-cols">
        <Section title="Profile">
          <dl className="x-kv">
            <dt>Roles</dt><dd>{ctx.roles(companyId).length ? <RolesHow ctx={ctx} companyId={companyId} /> : <Nil why="No role record linked and no Roles set" />}</dd>
            <dt>Status</dt><dd>{val('COMPANY_STATUS', 'Status', ctx.listLabel('CRM_COMPANY_STATUS', v.COMPANY_STATUS))}</dd>
            <dt>Coverage tier</dt><dd>{val('COMPANY_COVERAGE_TIER', 'Coverage Tier', ctx.listLabel('CRM_COVERAGE_TIER', v.COMPANY_COVERAGE_TIER))}</dd>
            <dt>Contact every</dt><dd>{v.COMPANY_CONTACT_CADENCE_DAYS ? val('COMPANY_CONTACT_CADENCE_DAYS', 'Contact Every (days)', `${v.COMPANY_CONTACT_CADENCE_DAYS} days`) : <Nil why="The tier's cadence applies" />}</dd>
            <dt>Coverage owner</dt><dd>{val('COMPANY_COVERAGE_OWNER', 'Coverage Owner')}</dd>
            <dt>Website</dt><dd>{val('COMPANY_WEBSITE', 'Website')}</dd>
            <dt>Email domains</dt><dd>{val('COMPANY_EMAIL_DOMAINS', 'Email Domains')}</dd>
            <dt>Main phone</dt><dd>{val('COMPANY_PHONE', 'Main Phone')}</dd>
            <dt>Address</dt><dd>{val('COMPANY_ADDRESS', 'Address')}</dd>
            <dt>City</dt><dd>{val('COMPANY_CITY', 'City')}</dd>
            <dt>Country</dt><dd>{val('COMPANY_COUNTRY', 'Country')}</dd>
          </dl>
        </Section>
        <KpiSection ctx={ctx} k={k} list={ctx.companyActivity(companyId)} whose={c.name} companyId={companyId} />
      </div>
      <Section title="Role records" aside="The records that give it its roles">
        <Table
          head={['Role', 'Record']}
          empty="No role record points at this company yet."
          rows={links.map((l) => [ctx.listLabel('CRM_COMPANY_ROLE', l.roleCode), <a key="r" className="x-rec" href={host.href(recordHref(l.recordDomain, l.recordId))}>{l.recordName}</a>])}
        />
        {editable && unlinkedRoles.length > 0 && (
          <div className="x-toolbar x-pad">
            <span className="x-inline">
              <select aria-label="Role" value={linkRole} onChange={(e) => { setLinkRole(e.target.value); setLinkId(''); }}>
                <option value="">Link a role record…</option>
                {unlinkedRoles.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
              {linkRole && (
                <select aria-label="Record" value={linkId} onChange={(e) => setLinkId(e.target.value)}>
                  <option value="">Choose the record…</option>
                  {(ctx.book.unlinked[linkRole] || []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              )}
              <button className="btn btn-sm" disabled={busy || !linkId} onClick={() => void link()}>{busy ? <><Spinner />Linking…</> : 'Link'}</button>
            </span>
          </div>
        )}
        {error && <div className="x-error" role="alert">{error}</div>}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Company: People
// ---------------------------------------------------------------------------

export function PeopleTab({ ctx, companyId, editable, onSaved, onSelect }: { ctx: Ctx; companyId: string; editable: boolean; onSaved: () => void; onSelect: (item: string) => void }) {
  const host = useSurfaceHost();
  const [adding, setAdding] = useState<'' | 'new' | 'existing'>('');
  const [contactId, setContactId] = useState('');
  const [role, setRole] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = ctx.people(companyId);
  const current = people.filter((a) => ctx.current(a));
  const past = people.filter((a) => !ctx.current(a));
  const here = new Set(current.map((a) => a.contactId));
  const k = ctx.companyKpis(companyId);
  const addExisting = async () => {
    if (!contactId) return;
    setBusy(true); setError(null);
    const r = await createAffiliation(host, { contactId, companyId, role: role || null, title: title || null, primary: !(ctx.affByContact.get(contactId) || []).some((a) => ctx.current(a)) });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    setAdding(''); setContactId(''); setRole(''); setTitle('');
    onSaved();
  };
  const rowsOf = (list: typeof people) => list.map((a) => {
    const contact = a.contactId ? ctx.contact.get(a.contactId) : null;
    const s = a.contactId ? ctx.contactStale(a.contactId) : null;
    const av = (code: string, name: string, shown?: string) => <Val id={a.id} domain="CONTACT_AFFILIATION" code={code} name={name} value={a.values[code]} shown={shown} entityName={a.name} />;
    return [
      a.contactId ? <button key="n" type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${a.contactId}`)}>{ctx.nameOf(a.contactId)}</button> : <Nil />,
      av('CRM_AFF_ROLE', 'Role', ctx.listLabel('CRM_CONTACT_ROLE', a.values.CRM_AFF_ROLE)),
      av('CRM_AFF_TITLE', 'Title'),
      a.values.CRM_AFF_IS_PRIMARY === 'true' ? av('CRM_AFF_IS_PRIMARY', 'Main Affiliation', 'Main') : <span className="x-nil">—</span>,
      av('CRM_AFF_START', 'From', fmtDay(a.values.CRM_AFF_START)),
      a.values.CRM_AFF_END ? av('CRM_AFF_END', 'To', fmtDay(a.values.CRM_AFF_END)) : <span className="x-nil" title="Still there">—</span>,
      contact ? <Val key="e" id={contact.id} domain="CONTACT" code="CONTACT_EMAIL" name="Email" value={contact.values.CONTACT_EMAIL} entityName={contact.name} /> : <Nil />,
      s ? <Derived key="l" name="Last touch" how={() => staleHow(ctx, s, companyId, ctx.nameOf(a.contactId))}>{s.last ? `${fmtDay(dayOf(s.last.at))} · ${fmtDays(s.days)}` : 'never'}</Derived> : <Nil />,
      <a key="o" className="x-rec" href={host.href(recordHref('CONTACT_AFFILIATION', a.id))} title="Open the affiliation to change its role, title or dates">Open</a>,
    ];
  });
  const head = ['Name', 'Role', 'Title', 'Main', 'From', 'To', 'Email', 'Last touch', ''];
  return (
    <>
      <Facts items={[
        { label: 'People now there', value: <Derived name="People now there" how={() => peopleHow(ctx, companyId)}>{fmtCount(current.length)}</Derived> },
        { label: 'Touched in 90 days', value: <Derived name="People touched" how={() => peopleHow(ctx, companyId)}>{k.activePeople ? `${k.peopleTouched90} of ${k.activePeople}` : '—'}</Derived>, note: k.coverage == null ? undefined : `${fmtPct(k.coverage)} coverage` },
        { label: 'Past', value: <Derived name="Past" how={() => ({ title: 'People who have left', value: fmtCount(past.length), formula: 'Affiliations with an end date on or before the As Of date.', rows: past.map((a) => ({ label: ctx.nameOf(a.contactId), value: fmtDay(a.values.CRM_AFF_END) })) })}>{fmtCount(past.length)}</Derived> },
      ]} />
      {editable && (
        <div className="x-toolbar">
          <button className="btn btn-sm btn-primary" onClick={() => setAdding(adding === 'new' ? '' : 'new')}>Add a person</button>
          <button className="btn btn-sm" onClick={() => setAdding(adding === 'existing' ? '' : 'existing')}>Add someone already in the CRM</button>
        </div>
      )}
      {adding === 'new' && <ContactForm ctx={ctx} companyId={companyId} title="Add a person" onDone={() => { setAdding(''); onSaved(); }} />}
      {adding === 'existing' && (
        <Section title="Add someone already in the CRM">
          <div className="x-formgrid">
            <label>Person
              <select value={contactId} onChange={(e) => setContactId(e.target.value)}>
                <option value="">Choose…</option>
                {ctx.book.contacts.filter((c) => !here.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}{ctx.mainAffiliation(c.id)?.companyId ? `, ${ctx.nameOf(ctx.mainAffiliation(c.id)?.companyId)}` : ''}</option>)}
              </select>
            </label>
            <label>Role
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="">Choose…</option>
                {(ctx.book.lists.CRM_CONTACT_ROLE || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
            </label>
            <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          </div>
          {error && <div className="x-error" role="alert">{error}</div>}
          <div className="x-acts"><button className="btn btn-sm btn-primary" disabled={busy || !contactId} onClick={() => void addExisting()}>{busy ? <><Spinner />Adding…</> : 'Add affiliation'}</button></div>
        </Section>
      )}
      <Section title="Now there" aside={`at ${fmtDay(ctx.asOf)}`}>
        <Table head={head} empty="Nobody recorded at this company yet." rows={rowsOf(current)} />
      </Section>
      {past.length > 0 && (
        <Section title="Past">
          <Table head={head} empty="" rows={rowsOf(past)} />
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Person: Profile
// ---------------------------------------------------------------------------

export function ProfileTab({ ctx, contactId, onSelect }: { ctx: Ctx; contactId: string; onSelect: (item: string) => void }) {
  const host = useSurfaceHost();
  const c = ctx.contact.get(contactId);
  if (!c) return null;
  const v = c.values;
  const main = ctx.mainAffiliation(contactId);
  const s = ctx.contactStale(contactId);
  const list = ctx.contactActivity(contactId);
  const k = ctx.kpis(list, [contactId]);
  const val = (code: string, name: string, shown?: string) => <Val id={c.id} domain="CONTACT" code={code} name={name} value={v[code]} shown={shown} entityName={c.name} />;
  return (
    <>
      <StaleFacts ctx={ctx} s={s} companyId={main?.companyId ?? null} whose={c.name} />
      <div className="x-cols">
        <Section title="How to reach them">
          <dl className="x-kv">
            <dt>Status</dt><dd><Status text={ctx.listLabel('CRM_CONTACT_STATUS', v.CONTACT_STATUS || 'ACTIVE')} tone={!v.CONTACT_STATUS || v.CONTACT_STATUS === 'ACTIVE' ? 'ok' : 'na'} target={v.CONTACT_STATUS ? bind(c.id, 'CONTACT', 'CONTACT_STATUS', 'Status', c.name) : null} /></dd>
            <dt>Email</dt><dd>{val('CONTACT_EMAIL', 'Email')}</dd>
            <dt>Other emails</dt><dd>{val('CONTACT_OTHER_EMAILS', 'Other Emails')}</dd>
            <dt>Work phone</dt><dd>{val('CONTACT_PHONE_WORK', 'Work Phone')}</dd>
            <dt>Mobile</dt><dd>{val('CONTACT_PHONE_MOBILE', 'Mobile')}</dd>
            <dt>Address</dt><dd>{val('CONTACT_ADDRESS', 'Address')}</dd>
            <dt>City</dt><dd>{val('CONTACT_CITY', 'City')}</dd>
            <dt>Country</dt><dd>{val('CONTACT_COUNTRY', 'Country')}</dd>
            <dt>LinkedIn</dt><dd>{val('CONTACT_LINKEDIN', 'LinkedIn')}</dd>
            <dt>Coverage owner</dt><dd>{val('CONTACT_COVERAGE_OWNER', 'Coverage Owner')}</dd>
          </dl>
        </Section>
        <KpiSection ctx={ctx} k={k} list={list} whose={c.name} companyId={null} />
      </div>
      <Section title="Companies" aside="Every affiliation, now and past">
        <Table
          head={['Company', 'Role', 'Title', 'Main', 'From', 'To', '']}
          empty="Not affiliated with any company yet. Add them from a company's People tab."
          rows={(ctx.affByContact.get(contactId) || []).map((a) => {
            const av = (code: string, name: string, shown?: string) => <Val id={a.id} domain="CONTACT_AFFILIATION" code={code} name={name} value={a.values[code]} shown={shown} entityName={a.name} />;
            return [
              a.companyId ? <button key="c" type="button" className="x-linkbtn" onClick={() => onSelect(`company:${a.companyId}`)}>{ctx.nameOf(a.companyId)}</button> : <Nil />,
              av('CRM_AFF_ROLE', 'Role', ctx.listLabel('CRM_CONTACT_ROLE', a.values.CRM_AFF_ROLE)),
              av('CRM_AFF_TITLE', 'Title'),
              a.values.CRM_AFF_IS_PRIMARY === 'true' ? av('CRM_AFF_IS_PRIMARY', 'Main Affiliation', 'Main') : <span className="x-nil">—</span>,
              av('CRM_AFF_START', 'From', fmtDay(a.values.CRM_AFF_START)),
              a.values.CRM_AFF_END ? av('CRM_AFF_END', 'To', fmtDay(a.values.CRM_AFF_END)) : <span className="x-nil" title="Still there">—</span>,
              <a key="o" className="x-rec" href={host.href(recordHref('CONTACT_AFFILIATION', a.id))}>Open</a>,
            ];
          })}
        />
      </Section>
    </>
  );
}
