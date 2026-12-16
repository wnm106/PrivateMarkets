'use client';

import { useMemo } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import type { CrmAffiliation } from '../lib/data';
import { dayOf, fmtCount, fmtDay, KIND_LABEL } from '../lib/format';
import { recordHref } from '../lib/routes';
import { Ctx } from '../lib/view';
import { bind, Derived, gridHeight, Nil, Section, Status, Tiles, Val } from './common';
import { listHow, staleHow } from './how';

/** One person: last touch, how to reach them and every company they have been at. */
export function ProfileTab({ ctx, contactId, onSelect }: { ctx: Ctx; contactId: string; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const c = ctx.contact.get(contactId);
  const affs = ctx.affByContact.get(contactId) || [];
  const columns = useMemo<SurfaceGridColumn<CrmAffiliation>[]>(() => {
    const av = (a: CrmAffiliation, code: string, name: string, shown?: string) => <Val id={a.id} domain="CONTACT_AFFILIATION" code={code} name={name} value={a.values[code]} shown={shown} entityName={a.name} />;
    return [
      { id: 'company', header: 'Company', value: (a) => ctx.nameOf(a.companyId), minWidth: 200, flex: 2, cell: (a) => (a.companyId ? <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${a.companyId}`)}>{ctx.nameOf(a.companyId)}</button> : <Nil />) },
      { id: 'role', header: 'Role', value: (a) => ctx.listLabel('CRM_CONTACT_ROLE', a.values.CRM_AFF_ROLE), minWidth: 120, cell: (a) => av(a, 'CRM_AFF_ROLE', 'Role', ctx.listLabel('CRM_CONTACT_ROLE', a.values.CRM_AFF_ROLE)) },
      { id: 'title', header: 'Title', value: (a) => a.values.CRM_AFF_TITLE ?? null, minWidth: 160, flex: 1, cell: (a) => av(a, 'CRM_AFF_TITLE', 'Title') },
      { id: 'main', header: 'Main', value: (a) => (a.values.CRM_AFF_IS_PRIMARY === 'true' ? 'Main' : null), minWidth: 80, cell: (a) => (a.values.CRM_AFF_IS_PRIMARY === 'true' ? av(a, 'CRM_AFF_IS_PRIMARY', 'Main Affiliation', 'Main') : <Nil why="Not the main one" />) },
      { id: 'from', header: 'From', value: (a) => a.values.CRM_AFF_START ?? null, minWidth: 110, cell: (a) => av(a, 'CRM_AFF_START', 'From', fmtDay(a.values.CRM_AFF_START)) },
      { id: 'to', header: 'To', value: (a) => a.values.CRM_AFF_END ?? null, minWidth: 110, cell: (a) => (a.values.CRM_AFF_END ? av(a, 'CRM_AFF_END', 'To', fmtDay(a.values.CRM_AFF_END)) : <Nil why="Still there" />) },
      { id: 'open', header: '', value: () => null, minWidth: 70, cell: (a) => <a className="x-rec" href={host.href(recordHref('CONTACT_AFFILIATION', a.id))}>Open</a> },
    ];
  }, [ctx, host, onSelect]);
  if (!c) return null;
  const v = c.values;
  const main = ctx.mainAffiliation(contactId);
  const s = ctx.contactStale(contactId);
  const list = ctx.contactActivity(contactId);
  const k = ctx.kpis(list, [contactId]);
  const how = () => staleHow(ctx, s, main?.companyId ?? null, c.name);
  const val = (code: string, name: string, shown?: string) => <Val id={c.id} domain="CONTACT" code={code} name={name} value={v[code]} shown={shown} entityName={c.name} />;
  return (
    <>
      <Tiles items={[
        { key: 'last', label: 'Last touch', value: <Derived name="Last touch" how={how}>{s.last ? fmtDay(dayOf(s.last.at)) : 'never'}</Derived>, note: s.last ? KIND_LABEL[s.last.kind] ?? s.last.kind : undefined },
        { key: 'days', label: 'Days since', tone: s.days != null && s.days > 90 ? 'bad' : s.days != null && s.days > 30 ? 'warn' : null, value: <Derived name="Days since" how={how}>{s.days == null ? '—' : fmtCount(s.days)}</Derived> },
        { key: '90', label: 'Touches in 90 days', value: <Derived name="Touches in 90 days" how={() => listHow(ctx, `${c.name}: touches in 90 days`, fmtCount(k.total90), 'Emails, meetings, calls and notes they were on in the 90 days to the As Of date.', ctx.within(list.filter((i) => i.kind !== 'TASK'), 90))}>{fmtCount(k.total90)}</Derived>, note: `${fmtCount(k.prior90)} in the 90 before` },
        { key: 'tasks', label: 'Open tasks', value: <Derived name="Open tasks" how={() => listHow(ctx, 'Open tasks', fmtCount(k.openTasks), 'Tasks with them and no done date.', list.filter((i) => i.kind === 'TASK' && !i.doneAt))}>{fmtCount(k.openTasks)}</Derived> },
      ]} />
      <Section title="How to reach them">
        <dl className="x-kv">
          <dt>Status</dt><dd><Status text={ctx.listLabel('CRM_CONTACT_STATUS', v.CONTACT_STATUS || 'ACTIVE')} tone={!v.CONTACT_STATUS || v.CONTACT_STATUS === 'ACTIVE' ? 'ok' : 'na'} target={v.CONTACT_STATUS ? bind(c.id, 'CONTACT', 'CONTACT_STATUS', 'Status', c.name) : null} /></dd>
          <dt>Email</dt><dd>{val('CONTACT_EMAIL', 'Email')}</dd>
          <dt>Other emails</dt><dd>{val('CONTACT_OTHER_EMAILS', 'Other Emails')}</dd>
          <dt>Work phone</dt><dd>{val('CONTACT_PHONE_WORK', 'Work Phone')}</dd>
          <dt>Mobile</dt><dd>{val('CONTACT_PHONE_MOBILE', 'Mobile')}</dd>
          <dt>City</dt><dd>{val('CONTACT_CITY', 'City')}</dd>
          <dt>Country</dt><dd>{val('CONTACT_COUNTRY', 'Country')}</dd>
          <dt>LinkedIn</dt><dd>{val('CONTACT_LINKEDIN', 'LinkedIn')}</dd>
          <dt>Coverage owner</dt><dd>{val('CONTACT_COVERAGE_OWNER', 'Coverage Owner')}</dd>
        </dl>
      </Section>
      <Section title="Companies" aside="Every affiliation, now and past">
        <host.Grid<CrmAffiliation> rows={affs} columns={columns} rowId={(a) => a.id} height={gridHeight(affs.length, 40, 320)} rowHeight={40} emptyMessage="Not affiliated with any company yet. Add them from a company's Contacts tab." />
      </Section>
    </>
  );
}
