'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { createAffiliation, type CrmAffiliation } from '../lib/data';
import { dayOf, fmtCount, fmtDay } from '../lib/format';
import { recordHref } from '../lib/routes';
import { contactRows, Ctx, type ContactRow, type Filters } from '../lib/view';
import { bind, Derived, gridHeight, Nil, Section, Since, Spinner, Status, Tiles, Val } from './common';
import { staleHow } from './how';
import { ContactForm, LogTouchForm } from './forms';

type Pill = 'all' | 'quiet' | 'never' | 'nocfo';
const PILLS: Array<[Pill, string]> = [['all', 'All'], ['quiet', 'No contact in 90+ days'], ['never', 'Never contacted'], ['nocfo', 'Company has no CFO on file']];

export function ContactsTab({ ctx, filters, editable, onSaved, onSelect }: { ctx: Ctx; filters: Filters; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const [pillParam, setPill] = host.useQueryParam('people');
  const [sort, setSort] = host.useQueryParam('psort');
  const pill = (PILLS.some(([p]) => p === pillParam) ? pillParam : 'all') as Pill;
  const [adding, setAdding] = useState(false);
  const all = useMemo(() => contactRows(ctx, filters), [ctx, filters]);
  const sets: Record<Pill, ContactRow[]> = {
    all, quiet: all.filter((r) => r.daysSince != null && r.daysSince > 90), never: all.filter((r) => r.daysSince == null), nocfo: all.filter((r) => r.noCfo),
  };
  const left = all.filter((r) => r.status !== 'ACTIVE');
  const rows = sets[pill];
  const count = (name: string, list: ContactRow[], formula: string) => <Derived name={name} how={() => ({ title: name, value: fmtCount(list.length), formula, rows: list.slice(0, 60).map((r) => ({ label: r.contact.name, sub: ctx.nameOf(r.companyId) || undefined, value: r.daysSince == null ? 'never' : `${r.daysSince} days` })), more: Math.max(0, list.length - 60) })}>{fmtCount(list.length)}</Derived>;
  const columns = useMemo<SurfaceGridColumn<ContactRow>[]>(() => [
    {
      id: 'name', header: 'Name', value: (r) => r.contact.name, minWidth: 190, flex: 2, searchText: (r) => `${r.contact.values.CONTACT_EMAIL ?? ''}`,
      cell: (r) => <span className="x-name"><button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${r.contact.id}`)}>{r.contact.name}</button>{r.status !== 'ACTIVE' && <small><Status text={ctx.listLabel('CRM_CONTACT_STATUS', r.status)} tone="na" target={bind(r.contact.id, 'CONTACT', 'CONTACT_STATUS', 'Status', r.contact.name)} /></small>}</span>,
    },
    { id: 'company', header: 'Company', value: (r) => ctx.nameOf(r.companyId) || null, minWidth: 170, flex: 2, cell: (r) => (r.companyId ? <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${r.companyId}`)}>{ctx.nameOf(r.companyId)}</button> : <Nil why="No affiliation" />) },
    { id: 'role', header: 'Role', value: (r) => (r.aff ? ctx.listLabel('CRM_CONTACT_ROLE', r.aff.values.CRM_AFF_ROLE) : null), minWidth: 120, cell: (r) => <Val id={r.aff?.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_ROLE" name="Role" value={r.aff?.values.CRM_AFF_ROLE} shown={ctx.listLabel('CRM_CONTACT_ROLE', r.aff?.values.CRM_AFF_ROLE)} entityName={r.aff?.name} /> },
    { id: 'title', header: 'Title', value: (r) => r.aff?.values.CRM_AFF_TITLE ?? null, minWidth: 160, flex: 1, cell: (r) => <Val id={r.aff?.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_TITLE" name="Title" value={r.aff?.values.CRM_AFF_TITLE} entityName={r.aff?.name} /> },
    {
      id: 'owner', header: 'Owner', value: (r) => r.owner?.name ?? null, minWidth: 130,
      cell: (r) => (r.contact.values.CONTACT_COVERAGE_OWNER ? <Val id={r.contact.id} domain="CONTACT" code="CONTACT_COVERAGE_OWNER" name="Coverage Owner" value={r.contact.values.CONTACT_COVERAGE_OWNER} shown={r.owner?.name} entityName={r.contact.name} />
        : r.companyId && r.owner ? <Val id={r.companyId} domain="COMPANY" code="COMPANY_COVERAGE_OWNER" name="Coverage Owner" value={ctx.company.get(r.companyId)?.values.COMPANY_COVERAGE_OWNER} shown={r.owner.name} entityName={ctx.nameOf(r.companyId)} /> : <Nil why="No owner" />),
    },
    { id: 'last', header: 'Last touch', value: (r) => (r.last ? dayOf(r.last.at) : null), minWidth: 120, cell: (r) => <Derived name="Last touch" how={() => staleHow(ctx, ctx.contactStale(r.contact.id), r.companyId, r.contact.name)}>{r.last ? fmtDay(dayOf(r.last.at)) : 'never'}</Derived> },
    { id: 'since', header: 'Since', kind: 'number', value: (r) => r.daysSince ?? 1e9, minWidth: 90, cell: (r) => <Since days={r.daysSince} how={() => staleHow(ctx, ctx.contactStale(r.contact.id), r.companyId, r.contact.name)} /> },
  ], [ctx, onSelect]);
  return (
    <>
      <Tiles items={[
        { key: 'people', label: 'People', value: count('People', all, 'Everyone in the CRM whose main company passes the filters, or everyone.') },
        { key: 'quiet', label: 'No contact in 90+ days', tone: sets.quiet.length ? 'warn' : null, value: count('No contact in 90+ days', sets.quiet, 'People whose last touch is more than 90 days before the As Of date.') },
        { key: 'never', label: 'Never contacted', value: count('Never contacted', sets.never, 'People with no email, meeting, call or note on record.') },
        { key: 'left', label: 'Left or do not contact', value: count('Left or do not contact', left, 'People whose Status is Left or Do not contact.') },
      ]} />
      <div className="x-toolbar">
        <div className="x-pills" role="radiogroup" aria-label="Show">
          {PILLS.map(([p, label]) => <button key={p} type="button" role="radio" aria-checked={pill === p} className={pill === p ? 'on' : ''} onClick={() => setPill(p === 'all' ? null : p)}>{label}</button>)}
        </div>
        {editable && <button className="btn btn-sm btn-primary x-push" onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : 'Add a contact'}</button>}
      </div>
      {adding && <ContactForm ctx={ctx} companyId={null} onDone={() => { setAdding(false); onSaved(); }} />}
      <Section title={PILLS.find(([p]) => p === pill)?.[1] === 'All' ? 'Contacts' : PILLS.find(([p]) => p === pill)?.[1] ?? 'Contacts'} aside="Longest since a touch first">
        <host.Grid<ContactRow>
          rows={rows} columns={columns} rowId={(r) => r.contact.id} sort={[sort, setSort]}
          search={{ placeholder: 'Find a name, company or title', noun: ['person', 'people'] }}
          height={gridHeight(rows.length + 1)} rowHeight={44} emptyMessage="Nobody matches."
        />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// One company's contacts
// ---------------------------------------------------------------------------

interface PersonRow { id: string; aff: CrmAffiliation; current: boolean }

export function CompanyContactsTab({ ctx, companyId, seat, onSeat, editable, onSaved, onSelect }: {
  ctx: Ctx; companyId: string; seat: string | null; onSeat: (seat: string | null) => void; editable: boolean; onSaved: () => void; onSelect: (key: string) => void;
}) {
  const host = useSurfaceHost();
  const setSeat = onSeat;
  const [addingState, setAdding] = useState<'' | 'new' | 'existing'>('');
  const adding = seat != null && seat !== '' || addingState === 'new' ? 'new' : addingState;
  const [logFor, setLogFor] = useState<string | null>(null);
  const r = ctx.row(companyId);
  const seatInfo = seat ? ctx.seats.find((s) => s.code === seat) : null;
  const rows: PersonRow[] = ctx.people(companyId).filter((a) => a.contactId && ctx.contact.has(a.contactId)).map((a) => ({ id: a.id, aff: a, current: ctx.current(a) }));
  const columns = useMemo<SurfaceGridColumn<PersonRow>[]>(() => [
    {
      id: 'name', header: 'Name', value: (p) => ctx.nameOf(p.aff.contactId), minWidth: 200, flex: 2,
      cell: (p) => {
        const c = ctx.contact.get(p.aff.contactId as string);
        const status = c?.values.CONTACT_STATUS || 'ACTIVE';
        return (
          <span className="x-name">
            <button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${p.aff.contactId}`)}>{ctx.nameOf(p.aff.contactId)}</button>
            <small className="x-chips">
              {p.aff.values.CRM_AFF_PRIMARY_CONTACT === 'true' && <Val id={p.aff.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_PRIMARY_CONTACT" name="Primary Contact" value="true" shown="Primary" entityName={p.aff.name} />}
              {status !== 'ACTIVE' && <Status text={ctx.listLabel('CRM_CONTACT_STATUS', status)} tone="na" target={bind(c?.id, 'CONTACT', 'CONTACT_STATUS', 'Status', c?.name)} />}
            </small>
          </span>
        );
      },
    },
    { id: 'title', header: 'Title', value: (p) => p.aff.values.CRM_AFF_TITLE ?? null, minWidth: 170, flex: 1, cell: (p) => <Val id={p.aff.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_TITLE" name="Title" value={p.aff.values.CRM_AFF_TITLE} entityName={p.aff.name} /> },
    { id: 'role', header: 'Role', value: (p) => ctx.listLabel('CRM_CONTACT_ROLE', p.aff.values.CRM_AFF_ROLE), minWidth: 120, cell: (p) => <Val id={p.aff.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_ROLE" name="Role" value={p.aff.values.CRM_AFF_ROLE} shown={ctx.listLabel('CRM_CONTACT_ROLE', p.aff.values.CRM_AFF_ROLE)} entityName={p.aff.name} /> },
    { id: 'email', header: 'Email', value: (p) => ctx.contact.get(p.aff.contactId as string)?.values.CONTACT_EMAIL ?? null, minWidth: 190, flex: 1, cell: (p) => { const c = ctx.contact.get(p.aff.contactId as string); return <Val id={c?.id} domain="CONTACT" code="CONTACT_EMAIL" name="Email" value={c?.values.CONTACT_EMAIL} entityName={c?.name} />; } },
    { id: 'phone', header: 'Phone', value: (p) => { const v = ctx.contact.get(p.aff.contactId as string)?.values; return v?.CONTACT_PHONE_WORK || v?.CONTACT_PHONE_MOBILE || null; }, minWidth: 130, cell: (p) => { const c = ctx.contact.get(p.aff.contactId as string); return c?.values.CONTACT_PHONE_WORK ? <Val id={c.id} domain="CONTACT" code="CONTACT_PHONE_WORK" name="Work Phone" value={c.values.CONTACT_PHONE_WORK} entityName={c.name} /> : <Val id={c?.id} domain="CONTACT" code="CONTACT_PHONE_MOBILE" name="Mobile" value={c?.values.CONTACT_PHONE_MOBILE} entityName={c?.name} />; } },
    { id: 'since', header: 'Last touch', kind: 'number', value: (p) => ctx.contactStale(p.aff.contactId as string).days ?? 1e9, minWidth: 110, cell: (p) => { const s = ctx.contactStale(p.aff.contactId as string); return <Since days={s.days} how={() => staleHow(ctx, s, companyId, ctx.nameOf(p.aff.contactId))} />; } },
    {
      id: 'act', header: '', value: () => null, minWidth: 190,
      cell: (p) => (
        <span className="x-inline">
          {editable && p.current && <button className="btn btn-sm" onClick={() => setLogFor(p.aff.contactId)}>Log touch</button>}
          <a className="x-rec" href={host.href(recordHref('CONTACT_AFFILIATION', p.aff.id))} title="Open the affiliation to change its role, title or dates">{p.current ? 'Open' : `Left ${fmtDay(p.aff.values.CRM_AFF_END)}`}</a>
        </span>
      ),
    },
  ], [ctx, companyId, editable, host, onSelect]);
  return (
    <>
      {editable && (
        <div className="x-toolbar">
          <button className="btn btn-sm btn-primary" onClick={() => { setSeat(null); setAdding(adding === 'new' ? '' : 'new'); }}>Add a contact</button>
          <button className="btn btn-sm" onClick={() => setAdding(adding === 'existing' ? '' : 'existing')}>Add someone already in the CRM</button>
        </div>
      )}
      {adding === 'new' && (
        <ContactForm
          key={seat ?? 'new'} ctx={ctx} companyId={companyId}
          title={seatInfo ? `Add a ${seatInfo.label.toLowerCase()} contact` : 'Add a contact'}
          start={seatInfo ? { role: seatInfo.roles[0] ?? '', title: seatInfo.words[0] ? seatInfo.words[0].replace(/\b\w/g, (ch) => ch.toUpperCase()) : '' } : undefined}
          onDone={() => { setAdding(''); setSeat(null); onSaved(); }}
        />
      )}
      {adding === 'existing' && <AddExisting ctx={ctx} companyId={companyId} onDone={(saved) => { setAdding(''); if (saved) onSaved(); }} />}
      {logFor && <LogTouchForm ctx={ctx} companyId={companyId} contactId={logFor} title={`Log a touch with ${ctx.nameOf(logFor)}`} onDone={(saved) => { setLogFor(null); if (saved) onSaved(); }} />}
      <Section title="People" aside={`${r.touched.touched} of ${r.touched.of} touched in 90 days`}>
        <host.Grid<PersonRow>
          rows={rows} columns={columns} rowId={(p) => p.id}
          groupBy={{ key: (p) => (p.current ? 'NOW' : 'PAST'), label: (k) => (k === 'NOW' ? 'Now there' : 'Past'), order: ['NOW', 'PAST'] }}
          search={{ placeholder: 'Find a person', noun: ['person', 'people'] }}
          height={gridHeight(rows.length + 3, 44)} rowHeight={44} emptyMessage="Nobody recorded at this company yet."
        />
      </Section>
    </>
  );
}

function AddExisting({ ctx, companyId, onDone }: { ctx: Ctx; companyId: string; onDone: (saved: boolean) => void }) {
  const host = useSurfaceHost();
  const here = new Set(ctx.people(companyId, true).map((a) => a.contactId));
  const [contactId, setContactId] = useState('');
  const [role, setRole] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!contactId) return;
    setBusy(true); setError(null);
    const r = await createAffiliation(host, { contactId, companyId, role: role || null, title: title || null, primary: !(ctx.affByContact.get(contactId) || []).some((a) => ctx.current(a)) });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onDone(true);
  };
  return (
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
            {(ctx.book.lists.CRM_CONTACT_ROLE || []).map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}
          </select>
        </label>
        <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      </div>
      {error && <div className="x-error" role="alert">{error}</div>}
      <div className="x-acts">
        <button className="btn btn-sm btn-primary" disabled={busy || !contactId} onClick={() => void save()}>{busy ? <><Spinner />Adding…</> : 'Add affiliation'}</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => onDone(false)}>Cancel</button>
      </div>
    </Section>
  );
}
