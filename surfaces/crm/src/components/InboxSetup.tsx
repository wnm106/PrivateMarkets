'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { createCompany, decideStaged, excludeRecords, saveInternalDomains, type CrmStaged } from '../lib/data';
import { dayOf, fmtCount, fmtDay, fmtPct } from '../lib/format';
import { recordHref } from '../lib/routes';
import { nameFromDomain } from '../lib/company-match';
import { Ctx, setupView, stagedViews, type StagedView, type UnmappedRecord } from '../lib/view';
import type { Cluster } from '../lib/metrics';
import { Bar, Derived, gridHeight, Nil, Section, Spinner, Tiles } from './common';
import { CompanyForm, CompanyMatchNote, CompanyPick, resolveCompany, useCompanyChoice } from './forms';

const DECIDED_LABEL: Record<string, string> = { APPROVED: 'New contact', MERGED: 'Merged', DISMISSED: 'Dismissed', INTERNAL: 'This is us' };

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

export function InboxTab({ ctx, companyId, editable, onSaved, onSelect }: { ctx: Ctx; companyId?: string | null; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const open = useMemo(() => stagedViews(ctx).filter((v) => !companyId || v.companyId === companyId), [ctx, companyId]);
  const decided = ctx.book.staged.filter((s) => s.status !== 'OPEN' && (!companyId || s.companyId === companyId));
  const [done, setDone] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const undo = async (s: CrmStaged) => {
    setUndoing(s.id);
    const r = await decideStaged(host, { id: s.id, action: 'REOPEN' });
    setUndoing(null);
    if (!r.error) { setDone(`${s.address} is back to review.`); onSaved(); }
  };
  const decidedCols = useMemo<SurfaceGridColumn<CrmStaged>[]>(() => [
    { id: 'address', header: 'Address', value: (s) => s.address, minWidth: 220, flex: 2 },
    { id: 'decision', header: 'Decision', value: (s) => DECIDED_LABEL[s.status] ?? s.status, minWidth: 130, cell: (s) => <span className={`da-st ${s.status === 'DISMISSED' ? 'na' : 'ok'}`}>{DECIDED_LABEL[s.status] ?? s.status}</span> },
    { id: 'contact', header: 'Contact', value: (s) => ctx.nameOf(s.contactId) || null, minWidth: 160, cell: (s) => (s.contactId ? <button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${s.contactId}`)}>{ctx.nameOf(s.contactId) || 'Contact'}</button> : <Nil />) },
    { id: 'when', header: 'When', value: (s) => dayOf(s.decidedAt), minWidth: 110, cell: (s) => fmtDay(dayOf(s.decidedAt)) },
    { id: 'undo', header: '', value: () => null, minWidth: 90, cell: (s) => (editable ? <button className="btn btn-sm" disabled={undoing === s.id} onClick={() => void undo(s)}>{undoing === s.id ? <Spinner /> : null}Undo</button> : null) },
  ], [ctx, editable, undoing, onSelect]);
  const count = (name: string, list: Array<{ label: string; value: string }>, formula: string) => <Derived name={name} how={() => ({ title: name, value: fmtCount(list.length), formula, rows: list.slice(0, 60) })}>{fmtCount(list.length)}</Derived>;
  return (
    <>
      <Tiles items={[
        { key: 'open', label: 'To review', tone: open.length ? 'warn' : null, value: count('To review', open.map((v) => ({ label: v.staged.address, value: `${v.staged.seen} seen` })), 'Addresses on emails that no contact holds, with no decision yet.') },
        { key: 'guess', label: 'With a company guess', value: count('With a company guess', open.filter((v) => v.suggestion.kind === 'COMPANY').map((v) => ({ label: v.staged.address, value: ctx.nameOf(v.companyId) })), 'Addresses whose domain is a company\'s email domain or website, or that were on an email with the company.') },
        { key: 'decided', label: 'Decided', value: count('Decided', decided.map((s) => ({ label: s.address, value: DECIDED_LABEL[s.status] ?? s.status })), 'Addresses made into contacts, merged, marked as ours or dismissed.') },
      ]} />
      {done && <div className="x-ok" role="status">{done}</div>}
      <Section title="To review" aside="Most seen first">
        {open.length
          ? <ul className="x-acts-list">{open.map((v) => <StagedRow key={v.staged.id} ctx={ctx} view={v} editable={editable} onDone={(text) => { setDone(text); onSaved(); }} />)}</ul>
          : <p className="x-empty">Nothing to review. An address on a published email that no contact holds is listed here.</p>}
      </Section>
      <Section title="Decided">
        <host.Grid<CrmStaged> rows={decided} columns={decidedCols} rowId={(s) => s.id} height={gridHeight(decided.length, 40, 360)} rowHeight={40} emptyMessage="Nothing decided yet." />
      </Section>
    </>
  );
}

function StagedRow({ ctx, view, editable, onDone }: { ctx: Ctx; view: StagedView; editable: boolean; onDone: (text: string) => void }) {
  const host = useSurfaceHost();
  const row = view.staged;
  const sug = view.suggestion;
  const [mode, setMode] = useState<'' | 'approve' | 'merge'>('');
  const [first, setFirst] = useState(row.firstName ?? '');
  const [last, setLast] = useState(row.lastName ?? '');
  const co = useCompanyChoice(ctx, row.address, view.companyId ?? row.companyId ?? '');
  const [role, setRole] = useState('');
  const [title, setTitle] = useState('');
  const [contactId, setContactId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decide = async (action: string, companyOverride?: string | null) => {
    setBusy(true); setError(null);
    let companyId: string | null = companyOverride ?? null;
    if (action === 'APPROVE' && companyOverride === undefined) {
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
    onDone(action === 'DISMISS' ? `${row.address} dismissed.` : action === 'INTERNAL' ? `${row.address} is one of us; it will not be staged again.` : `${row.address} ${action === 'APPROVE' ? 'is a new contact' : 'was merged'}; ${linked} email${linked === 1 ? '' : 's'} now count for them.`);
  };
  /** The suggested action in one tap: add to the company, make the company from the domain, or ours. */
  const primary = async () => {
    if (sug.kind === 'INTERNAL') return decide('INTERNAL');
    if (sug.kind === 'COMPANY') return decide('APPROVE', sug.companyId);
    setBusy(true); setError(null);
    const made = await createCompany(host, { name: nameFromDomain(sug.domain) || sug.domain, values: { COMPANY_WEBSITE: sug.domain, COMPANY_EMAIL_DOMAINS: sug.domain, COMPANY_ROLES: '', COMPANY_STATUS: 'ACTIVE' } });
    setBusy(false);
    if (made.error || !made.data) { setError(made.error || 'The company could not be made.'); return; }
    return decide('APPROVE', made.data);
  };
  const label = sug.kind === 'INTERNAL' ? 'This is us' : sug.kind === 'COMPANY' ? `Add to ${ctx.nameOf(sug.companyId)}` : `Create ${nameFromDomain(sug.domain) || sug.domain}`;
  return (
    <li className="x-act">
      <div className="x-acthead x-staged">
        <span className="x-when">{fmtDay(dayOf(row.lastSeenAt))}</span>
        <span><Derived name="Seen" how={() => ({ title: `${row.address}: seen`, value: `${row.seen} times`, formula: 'Emails published or logged with this address on them, from the first to the last seen.', rows: [{ label: 'First seen', value: fmtDay(dayOf(row.firstSeenAt)) }, { label: 'Last seen', value: fmtDay(dayOf(row.lastSeenAt)) }, ...(row.lastSubject ? [{ label: 'Last subject', value: row.lastSubject }] : [])] })}><span className="x-tag">seen {row.seen}×</span></Derived></span>
        <span className="x-subj"><b>{row.name || row.address}</b><small>{row.name ? row.address : ''}{row.lastSubject ? ` · last: ${row.lastSubject}` : ''}</small><small className="x-reason">{sug.reason}</small></span>
        {editable && (
          <span className="x-inline">
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void primary()}>{busy ? <Spinner /> : null}{label}</button>
            <button className="btn btn-sm" disabled={busy} onClick={() => setMode(mode === 'approve' ? '' : 'approve')}>Edit and add</button>
            <button className="btn btn-sm" disabled={busy} onClick={() => setMode(mode === 'merge' ? '' : 'merge')}>Merge</button>
            {sug.kind !== 'INTERNAL' && <button className="btn btn-sm" disabled={busy} onClick={() => void decide('INTERNAL')}>This is us</button>}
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
        </div>
      )}
      {error && <div className="x-error" role="alert">{error}</div>}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export function SetupTab({ ctx, editable, onSaved }: { ctx: Ctx; editable: boolean; onSaved: () => void }) {
  const host = useSurfaceHost();
  const s = useMemo(() => setupView(ctx), [ctx]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [domains, setDomains] = useState(ctx.book.internalDomains.join(', '));
  const [adding, setAdding] = useState(false);
  const seenDomains = [...new Set(ctx.book.staged.filter((x) => x.status === 'OPEN' && x.domain && !ctx.book.internalDomains.includes(x.domain)).map((x) => x.domain as string))].slice(0, 8);
  const run = async (key: string, fn: () => Promise<{ error: string | null }>, ok: string) => {
    setBusy(key); setError(null); setMessage(null);
    const r = await fn();
    setBusy(null);
    if (r.error) { setError(r.error); return; }
    setMessage(ok);
    onSaved();
  };
  const makeOne = (c: Cluster<UnmappedRecord>) => run(c.key, () => createCompany(host, { name: c.label, values: { COMPANY_ROLES: '', COMPANY_STATUS: 'ACTIVE' }, roleRecordIds: c.records.map((r) => r.id) }), `${c.label} made, with ${c.records.length} records linked.`);
  const excludeAll = (c: Cluster<UnmappedRecord>) => run(c.key, () => excludeRecords(host, c.records.map((r) => r.id), true, `Placeholder ${c.label}`), `${c.records.length} placeholder records excluded.`);
  const saveDomains = (list: string[]) => run('domains', () => saveInternalDomains(host, list), 'Domains saved. Open addresses on them are marked as ours.');
  const clusterCols = useMemo<SurfaceGridColumn<Cluster<UnmappedRecord>>[]>(() => [
    { id: 'label', header: 'Cluster', value: (c) => c.label, minWidth: 200, flex: 2, cell: (c) => <span className="x-name"><b>{c.label}</b><small>{c.kind === 'PARENT' ? c.records.map((r) => r.name).slice(0, 4).join(', ') : `${c.range ?? ''}`}</small></span> },
    { id: 'kind', header: 'Kind', value: (c) => (c.kind === 'PARENT' ? 'Same parent' : 'Placeholders'), minWidth: 130 },
    { id: 'n', header: 'Records', kind: 'number', value: (c) => c.records.length, minWidth: 100, cell: (c) => <Derived name="Records" how={() => ({ title: c.label, value: fmtCount(c.records.length), formula: c.kind === 'PARENT' ? 'Role records with no company whose names share this parent once suffixes such as Group, Holdings, Partners and LLC are trimmed.' : 'Role records with no company whose names are this stem and a number.', rows: c.records.map((r) => ({ label: r.name, value: ctx.listLabel('CRM_COMPANY_ROLE', r.role) })) })}>{fmtCount(c.records.length)}</Derived> },
    {
      id: 'act', header: '', value: () => null, minWidth: 160,
      cell: (c) => (editable ? <button className="btn btn-sm" disabled={busy === c.key} onClick={() => void (c.kind === 'PARENT' ? makeOne(c) : excludeAll(c))}>{busy === c.key ? <Spinner /> : null}{c.kind === 'PARENT' ? 'Make 1 company' : 'Exclude all'}</button> : null),
    },
  ], [ctx, editable, busy]);
  const tiers = ctx.book.lists.CRM_COVERAGE_TIER || [];
  return (
    <>
      <Tiles items={[
        { key: 'companies', label: 'Companies', value: <Derived name="Companies" how={() => ({ title: 'Companies', value: fmtCount(ctx.book.companies.length), formula: 'Every company in the CRM.', rows: ctx.book.companies.slice(0, 60).map((c) => ({ label: c.name, value: ctx.roleLabels(c.id) })) })}>{fmtCount(ctx.book.companies.length)}</Derived> },
        { key: 'unmapped', label: 'Role records with no company', tone: s.unmapped.length ? 'warn' : null, value: <Derived name="Role records with no company" how={() => ({ title: 'Role records with no company', value: fmtCount(s.unmapped.length), formula: 'Issuers, sponsors, investors and other role records that point at no company and are not excluded.', rows: s.unmapped.slice(0, 60).map((r) => ({ label: r.name, value: ctx.listLabel('CRM_COMPANY_ROLE', r.role) })), more: Math.max(0, s.unmapped.length - 60) })}>{fmtCount(s.unmapped.length)}</Derived> },
        { key: 'mapped', label: 'Mapped', value: <Derived name="Mapped" how={() => ({ title: 'Share of role records mapped', value: fmtPct(s.pct), formula: 'Role records with a company over all role records not excluded.', rows: [{ label: 'With a company', value: fmtCount(s.mapped) }, { label: 'All', value: fmtCount(s.total) }] })}><span className="x-barcell"><Bar share={s.pct} />{fmtPct(s.pct)}</span></Derived>, note: `${fmtCount(s.mapped)} of ${fmtCount(s.total)}` },
        { key: 'domains', label: 'Our email domains', value: <Derived name="Our email domains" how={() => ({ title: 'Our email domains', value: fmtCount(ctx.book.internalDomains.length), formula: 'Domains marked as ours. Addresses on them are our people: never staged, counted as our side.', rows: ctx.book.internalDomains.map((d) => ({ label: d, value: 'ours' })) })}>{fmtCount(ctx.book.internalDomains.length)}</Derived> },
      ]} />
      {editable && <div className="x-toolbar"><button className="btn btn-sm" onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : 'Add a company'}</button></div>}
      {adding && <CompanyForm ctx={ctx} onDone={() => { setAdding(false); onSaved(); }} />}
      {message && <div className="x-ok" role="status">{message}</div>}
      {error && <div className="x-error" role="alert">{error}</div>}
      <Section title="Suggested clusters" aside={s.rest.length ? `${fmtCount(s.rest.length)} other records have no obvious parent` : undefined}>
        <host.Grid<Cluster<UnmappedRecord>> rows={s.clusters} columns={clusterCols} rowId={(c) => c.key} height={gridHeight(s.clusters.length, 48, 420)} rowHeight={48} emptyMessage="No cluster to suggest: every role record has its company, or none share a parent." />
        {s.rest.length > 0 && (
          <details className="x-pad">
            <summary>Records with no obvious parent</summary>
            <ul className="x-reclist">{s.rest.slice(0, 120).map((r) => <li key={r.id}><a className="x-rec" href={host.href(recordHref(r.domain, r.id))}>{r.name}</a></li>)}</ul>
          </details>
        )}
      </Section>
      <Section title="Our email domains" aside="Never staged; counted as our side">
        <div className="x-toolbar x-pad">
          <input aria-label="Our email domains" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="ourfirm.com, ourfirm.co.uk" disabled={!editable} />
          {editable && <button className="btn btn-sm" disabled={busy === 'domains'} onClick={() => void saveDomains(domains.split(/[,;\s]+/).map((d) => d.trim()).filter(Boolean))}>Save domains</button>}
        </div>
        {editable && seenDomains.length > 0 && (
          <p className="x-note x-pad">Seen on addresses to review: {seenDomains.map((d, n) => <span key={d}>{n > 0 && ', '}<button type="button" className="x-linkbtn" onClick={() => setDomains([...ctx.book.internalDomains, d].join(', '))}>{d}</button></span>)}. Add one if it is ours.</p>
        )}
      </Section>
      <Section title="Cadence by tier">
        <dl className="x-kv">
          {tiers.map((t) => [<dt key={`${t.code}-t`}>{t.label}</dt>, <dd key={`${t.code}-d`}><Derived name={`${t.label} cadence`} how={() => ({ title: `${t.label} cadence`, value: `${String(t.metadata.cadence_days ?? '—')} days`, formula: 'Set on the tier in the coverage tier list. A company\'s Contact Every (days) overrides it.' })}>every {String(t.metadata.cadence_days ?? '—')} days</Derived></dd>])}
          <dt>No tier</dt><dd>not scored (180 days shown as a guide)</dd>
        </dl>
      </Section>
    </>
  );
}
