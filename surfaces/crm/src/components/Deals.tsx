'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { tagInteraction } from '../lib/data';
import { dayOf, fmtCount, fmtDay, KIND_LABEL } from '../lib/format';
import { daysSinceTouch } from '../lib/metrics';
import { recordHref } from '../lib/routes';
import {
  companyDealDashboards, Ctx, fmtMoneyShort, groupDealDashboard, untagged,
  type DealDashboard, type DealRow, type DealSeatRow, type Filters,
} from '../lib/view';
import { bind, Derived, gridHeight, Nil, Section, Since, Spinner, Tiles, Val } from './common';
import { interactionHow, listHow } from './how';
import { ActivityTab } from './ActivityTab';

const NO_FILTERS: Filters = { lens: null, owner: null };

const dealVal = (r: DealRow, code: string, name: string, shown?: string) =>
  <Val id={r.deal.id} domain="DEAL" code={code} name={name} value={r.deal.values[code]} shown={shown} entityName={r.deal.name} />;

const borrowerIds = (r: DealRow): string[] => r.deal.borrowerCompanyIds ?? r.deal.companyIds;
const sponsorIds = (r: DealRow): string[] => r.deal.sponsorCompanyIds ?? r.deal.companyIds;

function CompanyLinks({ ctx, ids, onSelect, empty }: { ctx: Ctx; ids: string[]; onSelect: (key: string) => void; empty?: string }) {
  if (!ids.length) return <Nil why={empty ?? 'No company yet'} />;
  return (
    <span>
      {ids.map((id, n) => (
        <span key={id}>
          {n > 0 && ', '}
          <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${id}`)}>{ctx.nameOf(id)}</button>
        </span>
      ))}
    </span>
  );
}

const ROLE_COUNT_LABEL: Record<DealDashboard['role'], string> = {
  borrower: 'Deals as borrower', sponsor: 'Deals as sponsor', lender: 'Facilities', general: 'Deals',
};

function DashboardTiles({ ctx, dash }: { ctx: Ctx; dash: DealDashboard }) {
  const label = ROLE_COUNT_LABEL[dash.role];
  const dealRows = dash.deals.map((r) => ({
    label: r.deal.name, sub: `${r.stageLabel}${r.owner ? ` · ${r.owner}` : ''}`, value: fmtMoneyShort(r.size),
    bind: bind(r.deal.id, 'DEAL', 'DEAL_FACILITY_SIZE', 'Facility Size', r.deal.name),
  }));
  const seatRows = dash.seats.map((s) => ({
    label: s.row.deal.name, sub: s.roleLabel,
    value: fmtMoneyShort(s.row.size),
    bind: bind(s.row.deal.id, 'DEAL', 'DEAL_FACILITY_SIZE', 'Facility Size', s.row.deal.name),
  }));
  const rows = dash.role === 'lender' ? seatRows : dealRows;
  const countFormula = dash.role === 'borrower'
    ? 'Every deal where a company in view is the issuer/borrower.'
    : dash.role === 'sponsor'
      ? 'Every deal where a company in view is the sponsor showing the deal.'
      : dash.role === 'lender'
        ? 'Distinct facilities where a company in view holds a syndicate seat as lender or agent bank.'
        : 'Deals with a company in the CRM.';
  const openRows = rows.filter((_, n) => {
    const row = dash.role === 'lender' ? dash.seats[n]?.row : dash.deals[n];
    return row?.open;
  });
  return (
    <Tiles items={[
      { key: 'deals', label, value: <Derived name={label} how={() => ({ title: label, value: fmtCount(dash.dealCount), formula: countFormula, rows: rows.slice(0, 40) })}>{fmtCount(dash.dealCount)}</Derived> },
      { key: 'open', label: 'Open', value: <Derived name="Open deals" how={() => ({ title: `${label}: open`, value: fmtCount(dash.openCount), formula: 'Deals in this dashboard that have not reached the last stage of the deal stage list.', rows: openRows.slice(0, 40) })}>{fmtCount(dash.openCount)}</Derived> },
      { key: 'size', label: 'Facility size', value: <Derived name="Facility size" how={() => ({ title: `${label}: facility size`, value: fmtMoneyShort(dash.totalSize), formula: 'Facility Size added across the distinct deals in this dashboard.', rows: rows.slice(0, 40) })}>{fmtMoneyShort(dash.totalSize)}</Derived> },
      dash.role === 'lender'
        ? { key: 'agent', label: 'Agent bank roles', value: <Derived name="Agent bank roles" how={() => ({ title: 'Agent bank roles', value: fmtCount(dash.agentRoles), formula: 'Syndicate seats where the role is Administrative agent.', rows: dash.seats.filter((s) => s.seat.role === 'ADMINISTRATIVE_AGENT').slice(0, 40).map((s) => ({ label: s.row.deal.name, sub: s.roleLabel, value: fmtMoneyShort(s.row.size) })) })}>{fmtCount(dash.agentRoles)}</Derived> }
        : { key: 'comms', label: 'Communications tagged', value: <Derived name="Communications tagged" how={() => ({ title: 'Communications tagged', value: fmtCount(dash.commsCount), formula: 'Emails, meetings, calls and notes tagged to the deals in this dashboard.', rows: [...new Map([...dash.deals, ...dash.seats.map((s) => s.row)].flatMap((r) => r.comms).map((i) => [i.id, i])).values()].slice(0, 40).map((i) => ({ label: i.subject, sub: KIND_LABEL[i.kind] ?? i.kind, value: fmtDay(dayOf(i.occurredAt)) })) })}>{fmtCount(dash.commsCount)}</Derived> },
    ]} />
  );
}

function roleDealColumns(ctx: Ctx, role: DealDashboard['role'], onSelect: (key: string) => void): SurfaceGridColumn<DealRow>[] {
  const borrowerCol: SurfaceGridColumn<DealRow> = {
    id: 'borrower', header: 'Borrower', value: (r) => borrowerIds(r).map((id) => ctx.nameOf(id)).join(', '), minWidth: 180, flex: 2,
    cell: (r) => <CompanyLinks ctx={ctx} ids={borrowerIds(r)} onSelect={onSelect} empty="No borrower company yet" />,
  };
  const sponsorCol: SurfaceGridColumn<DealRow> = {
    id: 'sponsor', header: 'Sponsor', value: (r) => sponsorIds(r).map((id) => ctx.nameOf(id)).join(', '), minWidth: 180, flex: 2,
    cell: (r) => <CompanyLinks ctx={ctx} ids={sponsorIds(r)} onSelect={onSelect} empty="No sponsor company yet" />,
  };
  const counterpartyCol: SurfaceGridColumn<DealRow> = {
    id: 'cp', header: 'Counterparty', value: (r) => r.deal.companyIds.map((id) => ctx.nameOf(id)).join(', '), minWidth: 180, flex: 2,
    cell: (r) => <CompanyLinks ctx={ctx} ids={r.deal.companyIds} onSelect={onSelect} />,
  };
  const parties = role === 'borrower' ? [borrowerCol, sponsorCol] : role === 'sponsor' ? [sponsorCol, borrowerCol] : [counterpartyCol];
  return [
    { id: 'deal', header: 'Deal', value: (r) => r.deal.name, minWidth: 200, flex: 2, cell: (r) => <button type="button" className="x-linkbtn" onClick={() => onSelect(`deal:${r.deal.id}`)}>{r.deal.name}</button> },
    ...parties,
    { id: 'stage', header: 'Stage', value: (r) => r.stageLabel, minWidth: 130, cell: (r) => <span className="x-stage">{dealVal(r, 'DEAL_STAGE', 'Stage', r.stageLabel)}</span> },
    { id: 'size', header: 'Size', kind: 'number', value: (r) => r.size, minWidth: 100, cell: (r) => dealVal(r, 'DEAL_FACILITY_SIZE', 'Facility Size', fmtMoneyShort(r.size)) },
    { id: 'type', header: 'Type', value: (r) => r.type, minWidth: 110, cell: (r) => (r.type ? dealVal(r, 'DEAL_TYPE', 'Deal Type', r.type) : <Nil />) },
    { id: 'owner', header: 'Owner', value: (r) => r.owner, minWidth: 130, cell: (r) => dealVal(r, 'DEAL_TEAM', 'Deal Team') },
    { id: 'comms', header: 'Comms', kind: 'number', value: (r) => r.comms.length, minWidth: 90, cell: (r) => <Derived name="Communications" how={() => listHow(ctx, `${r.deal.name}: communications`, fmtCount(r.comms.length), 'Interactions tagged to the deal.', r.comms)}>{fmtCount(r.comms.length)}</Derived> },
    { id: 'last', header: 'Last comm', kind: 'number', value: (r) => (r.lastComm ? daysSinceTouch(dayOf(r.lastComm), ctx.asOf) : null), minWidth: 110, cell: (r) => <Since days={r.lastComm ? daysSinceTouch(dayOf(r.lastComm), ctx.asOf) : null} how={() => listHow(ctx, `${r.deal.name}: last communication`, r.lastComm ? fmtDay(dayOf(r.lastComm)) : 'none', 'The latest interaction tagged to the deal.', r.comms.slice(0, 1))} /> },
    { id: 'next', header: 'Next step', value: (r) => r.nextStep, minWidth: 200, flex: 2, cell: (r) => (r.nextStep ? <span className="x-name">{dealVal(r, 'DEAL_NEXT_STEP', 'Next Step')}{r.nextStepDue && <small>by {dealVal(r, 'DEAL_NEXT_STEP_DUE', 'Next Step Due', fmtDay(r.nextStepDue))}</small>}</span> : <Nil why="No next step set" />) },
  ];
}

function seatColumns(ctx: Ctx, onSelect: (key: string) => void, showInstitution: boolean): SurfaceGridColumn<DealSeatRow>[] {
  const lenderCol: SurfaceGridColumn<DealSeatRow> = {
    id: 'lender', header: 'Lender', value: (s) => s.seat.lenderName ?? (s.seat.lenderCompanyId ? ctx.nameOf(s.seat.lenderCompanyId) : ''), minWidth: 160, flex: 1,
    cell: (s) => (s.seat.lenderCompanyId
      ? <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${s.seat.lenderCompanyId}`)}>{s.seat.lenderName ?? ctx.nameOf(s.seat.lenderCompanyId)}</button>
      : (s.seat.lenderName ?? <Nil />)),
  };
  return [
    { id: 'deal', header: 'Deal', value: (s) => s.row.deal.name, minWidth: 200, flex: 2, cell: (s) => <span className="x-name"><button type="button" className="x-linkbtn" onClick={() => onSelect(`deal:${s.row.deal.id}`)}>{s.row.deal.name}</button>{s.row.type && <small>{s.row.type}</small>}</span> },
    ...(showInstitution ? [lenderCol] : []),
    { id: 'role', header: 'Role', value: (s) => s.roleLabel, minWidth: 140, cell: (s) => <Val id={s.seat.id} domain="SYNDICATE_SEAT" code="SEAT_ROLE" name="Role" value={s.seat.role} shown={s.roleLabel} entityName={s.seat.name} /> },
    { id: 'borrower', header: 'Borrower', value: (s) => borrowerIds(s.row).map((id) => ctx.nameOf(id)).join(', '), minWidth: 180, flex: 2, cell: (s) => <CompanyLinks ctx={ctx} ids={borrowerIds(s.row)} onSelect={onSelect} empty="No borrower company yet" /> },
    { id: 'stage', header: 'Stage', value: (s) => s.row.stageLabel, minWidth: 130, cell: (s) => <span className="x-stage">{dealVal(s.row, 'DEAL_STAGE', 'Stage', s.row.stageLabel)}</span> },
    { id: 'size', header: 'Size', kind: 'number', value: (s) => s.row.size, minWidth: 100, cell: (s) => dealVal(s.row, 'DEAL_FACILITY_SIZE', 'Facility Size', fmtMoneyShort(s.row.size)) },
    { id: 'syndicate', header: 'Syndicate', value: (s) => (s.row.syndicateStatus ? ctx.listLabel('SYNDICATE_STATUS', s.row.syndicateStatus) : null), minWidth: 120, cell: (s) => (s.row.syndicateStatus ? dealVal(s.row, 'SYNDICATE_STATUS', 'Syndicate Status', ctx.listLabel('SYNDICATE_STATUS', s.row.syndicateStatus)) : <Nil />) },
    { id: 'docs', header: 'Assignment docs', value: (s) => s.assignmentLabel, minWidth: 140, cell: (s) => <Val id={s.seat.id} domain="SYNDICATE_SEAT" code="ASSIGNMENT_STATUS" name="Assignment Documents" value={s.seat.assignmentStatus} shown={s.assignmentLabel} entityName={s.seat.name} /> },
    { id: 'comms', header: 'Comms', kind: 'number', value: (s) => s.row.comms.length, minWidth: 90, cell: (s) => <Derived name="Communications" how={() => listHow(ctx, `${s.row.deal.name}: communications`, fmtCount(s.row.comms.length), 'Interactions tagged to the deal.', s.row.comms)}>{fmtCount(s.row.comms.length)}</Derived> },
    { id: 'last', header: 'Last comm', kind: 'number', value: (s) => (s.row.lastComm ? daysSinceTouch(dayOf(s.row.lastComm), ctx.asOf) : null), minWidth: 110, cell: (s) => <Since days={s.row.lastComm ? daysSinceTouch(dayOf(s.row.lastComm), ctx.asOf) : null} how={() => listHow(ctx, `${s.row.deal.name}: last communication`, s.row.lastComm ? fmtDay(dayOf(s.row.lastComm)) : 'none', 'The latest interaction tagged to the deal.', s.row.comms.slice(0, 1))} /> },
  ];
}

function RoleDealGrid({ ctx, role, rows, onSelect, scope }: { ctx: Ctx; role: DealDashboard['role']; rows: DealRow[]; onSelect: (key: string) => void; scope: 'group' | 'company' }) {
  const host = useSurfaceHost();
  const columns = useMemo(() => roleDealColumns(ctx, role, onSelect), [ctx, role, onSelect]);
  const empty = role === 'borrower'
    ? (scope === 'group' ? 'No deal has a borrower in this group yet.' : 'No deal has this company as the borrower yet.')
    : role === 'sponsor'
      ? (scope === 'group' ? 'No deal has a sponsor in this group yet.' : 'No deal has this company as a sponsor yet.')
      : 'No deal with this company yet.';
  return (
    <host.Grid<DealRow>
      rows={rows} columns={columns} rowId={(r) => r.deal.id}
      search={{ placeholder: 'Find a deal or counterparty', noun: ['deal', 'deals'] }}
      height="calc(100vh - 330px)" rowHeight={44} emptyMessage={empty}
    />
  );
}

function SeatGrid({ ctx, seats, onSelect, showInstitution, scope }: { ctx: Ctx; seats: DealSeatRow[]; onSelect: (key: string) => void; showInstitution: boolean; scope: 'group' | 'company' }) {
  const host = useSurfaceHost();
  const columns = useMemo(() => seatColumns(ctx, onSelect, showInstitution), [ctx, onSelect, showInstitution]);
  const empty = scope === 'group'
    ? 'No facility names a company in this group as lender or agent bank yet.'
    : 'No facility names this company as lender or agent bank yet.';
  return (
    <host.Grid<DealSeatRow>
      rows={seats} columns={columns} rowId={(s) => s.seat.id}
      search={{ placeholder: 'Find a facility, lender or borrower', noun: ['facility', 'facilities'] }}
      height="calc(100vh - 330px)" rowHeight={44} emptyMessage={empty}
    />
  );
}

function RoleDashboard({ ctx, dash, onSelect, scope }: { ctx: Ctx; dash: DealDashboard; onSelect: (key: string) => void; scope: 'group' | 'company' }) {
  const title = dash.role === 'borrower'
    ? (scope === 'group' ? 'Borrower deal universe' : 'Deals as borrower')
    : dash.role === 'sponsor'
      ? (scope === 'group' ? 'Deals shown by sponsors' : 'Deals as sponsor')
      : dash.role === 'lender' ? 'Facilities and mandates' : 'Deals';
  const aside = dash.role === 'borrower'
    ? (scope === 'group' ? 'Every deal where a borrower in this group is the issuer' : 'Every deal where this company is the borrower')
    : dash.role === 'sponsor'
      ? (scope === 'group' ? 'Every deal where a sponsor in this group showed the deal' : 'Every deal where this company was the sponsor showing the deal')
      : dash.role === 'lender'
        ? 'Facilities named as lender and broadly syndicated loans named as agent bank'
        : 'Deals with a company in the CRM';
  return (
    <>
      <DashboardTiles ctx={ctx} dash={dash} />
      <Section title={title} aside={aside}>
        {dash.role === 'lender'
          ? <SeatGrid ctx={ctx} seats={dash.seats} onSelect={onSelect} showInstitution={scope === 'group'} scope={scope} />
          : <RoleDealGrid ctx={ctx} role={dash.role} rows={dash.deals} onSelect={onSelect} scope={scope} />}
      </Section>
    </>
  );
}

export function DealsTab({ ctx, filters, onSelect, onActivity }: { ctx: Ctx; filters?: Filters; onSelect: (key: string) => void; onActivity: (tag: string) => void }) {
  const host = useSurfaceHost();
  const [sort, setSort] = host.useQueryParam('dsort');
  const active = filters ?? NO_FILTERS;
  const dash = useMemo(() => groupDealDashboard(ctx, active), [ctx, active]);
  const rows = useMemo(() => ctx.crmDeals().map((d) => ctx.dealRow(d.id)), [ctx]);
  const columns = useMemo(() => roleDealColumns(ctx, 'general', onSelect), [ctx, onSelect]);
  if (dash) return <RoleDashboard ctx={ctx} dash={dash} onSelect={onSelect} scope="group" />;
  const open = rows.filter((r) => r.open);
  const loose = untagged(ctx, 30);
  const comms = rows.flatMap((r) => r.comms);
  return (
    <>
      <Tiles items={[
        { key: 'open', label: 'Open deals', value: <Derived name="Open deals" how={() => ({ title: 'Open deals', value: fmtCount(open.length), formula: 'Deals with a company in the CRM that have not reached the last stage of the deal stage list.', rows: open.map((r) => ({ label: r.deal.name, sub: r.stageLabel, value: fmtMoneyShort(r.size), bind: bind(r.deal.id, 'DEAL', 'DEAL_STAGE', 'Stage', r.deal.name) })) })}>{fmtCount(open.length)}</Derived>, note: <Derived name="Open deal size" how={() => ({ title: 'Size of open deals', value: fmtMoneyShort(open.reduce((s, r) => s + (r.size ?? 0), 0)), formula: 'The facility size of each open deal, added up.', rows: open.map((r) => ({ label: r.deal.name, value: fmtMoneyShort(r.size), bind: bind(r.deal.id, 'DEAL', 'DEAL_FACILITY_SIZE', 'Facility Size', r.deal.name) })) })}>{fmtMoneyShort(open.reduce((s, r) => s + (r.size ?? 0), 0))} in size</Derived> },
        { key: 'comms', label: 'Communications tagged', value: <Derived name="Communications tagged" how={() => listHow(ctx, 'Communications tagged to deals', fmtCount(comms.length), 'Emails, meetings, calls and notes tagged to a deal.', comms)}>{fmtCount(comms.length)}</Derived> },
        { key: 'untagged', label: 'Untagged in 30 days', tone: loose.length ? 'warn' : null, onPick: () => onActivity('untagged'), value: <Derived name="Untagged in 30 days" how={() => listHow(ctx, 'Untagged touches in 30 days', fmtCount(loose.length), 'Emails, meetings, calls and notes in the 30 days to the As Of date that carry no deal or campaign tag. Choose the tile to see them on Activity.', loose)}>{fmtCount(loose.length)}</Derived> },
      ]} />
      <Section title="Deals" aside="Deals with a company in the CRM">
        <host.Grid<DealRow>
          rows={rows} columns={columns} rowId={(r) => r.deal.id} sort={[sort, setSort]}
          search={{ placeholder: 'Find a deal or counterparty', noun: ['deal', 'deals'] }}
          height="calc(100vh - 330px)" rowHeight={44}
          emptyMessage="No deal has a company in the CRM yet. A deal's issuer and sponsor give it its counterparties once they have their companies (Setup)."
        />
      </Section>
    </>
  );
}

/** One deal: story, terms, stage stepper and the people involved. */
export function DealTab({ ctx, dealId, onSelect }: { ctx: Ctx; dealId: string; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const r = ctx.dealRow(dealId);
  const stages = ctx.book.lists.DEAL_STAGE || [];
  const at = stages.findIndex((s) => s.code === r.stage);
  const days = r.lastComm ? daysSinceTouch(dayOf(r.lastComm), ctx.asOf) : null;
  const story = `${r.deal.name} is at ${r.stageLabel.toLowerCase()} with ${r.comms.length} communication${r.comms.length === 1 ? '' : 's'} tagged${days != null ? `, the latest ${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`}` : ''}.`;
  const people = [...new Set(r.comms.flatMap((i) => i.parties.filter((p) => p.entityId && ctx.contact.has(p.entityId)).map((p) => p.entityId as string)))];
  return (
    <>
      <div className="x-headline">
        <p className="x-hl"><Derived name="Deal story" how={() => listHow(ctx, `${r.deal.name}: story`, story, 'The deal\'s stage, the interactions tagged to it and how long since the latest.', r.comms)}>{story}</Derived></p>
        <p className="x-hlsub">Next step: {r.nextStep ? <>{dealVal(r, 'DEAL_NEXT_STEP', 'Next Step')}{r.nextStepDue && <> by {dealVal(r, 'DEAL_NEXT_STEP_DUE', 'Next Step Due', fmtDay(r.nextStepDue))}</>}</> : 'none set'}.</p>
      </div>
      <ol className="x-stepper" aria-label="Deal stage">
        {stages.map((s, n) => <li key={s.code} className={n < at ? 'done' : n === at ? 'on' : undefined}>{n === at ? dealVal(r, 'DEAL_STAGE', 'Stage', s.label) : s.label}</li>)}
      </ol>
      <p className="x-note">The stage is changed on the <a className="x-rec" href={host.href(recordHref('DEAL', dealId))}>deal's own page</a>, where a stage change also books allocations.</p>
      <Section title="Terms">
        <dl className="x-kv">
          <dt>Counterparty</dt><dd><CompanyLinks ctx={ctx} ids={r.deal.companyIds} onSelect={onSelect} /></dd>
          <dt>Size</dt><dd>{dealVal(r, 'DEAL_FACILITY_SIZE', 'Facility Size', fmtMoneyShort(r.size))}</dd>
          <dt>Owner</dt><dd>{dealVal(r, 'DEAL_TEAM', 'Deal Team')}</dd>
          <dt>Stage</dt><dd>{dealVal(r, 'DEAL_STAGE', 'Stage', r.stageLabel)}</dd>
        </dl>
      </Section>
      <Section title="People involved" aside="On communications tagged to the deal">
        {people.length ? <ul className="x-list">{people.map((p) => <li key={p}><button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${p}`)}>{ctx.nameOf(p)}</button>{ctx.mainAffiliation(p)?.values.CRM_AFF_TITLE ? `, ${ctx.mainAffiliation(p)?.values.CRM_AFF_TITLE}` : ''}</li>)}</ul> : <p className="x-empty">Nobody yet: tag a communication to the deal.</p>}
      </Section>
    </>
  );
}

/** A deal's communications, and untagged touches with its counterparties to tag here. */
export function DealCommsTab({ ctx, dealId, filters, editable, onSaved, onSelect }: { ctx: Ctx; dealId: string; filters: Filters; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  const r = ctx.dealRow(dealId);
  const ids = new Set(r.deal.companyIds);
  const loose = [...new Map(ctx.within(r.deal.companyIds.flatMap((c) => ctx.companyActivity(c)), 90).filter((i) => i.kind !== 'TASK' && !ctx.tagsOf(i).length && ctx.companiesOf(i).some((c) => ids.has(c))).map((i) => [i.id, i])).values()];
  return (
    <>
      {loose.length > 0 && (
        <Section title={`Untagged with ${r.deal.companyIds.map((id) => ctx.nameOf(id)).join(', ')}`} aside="The last 90 days">
          <ul className="x-acts-list">{loose.slice(0, 20).map((i) => <TagHere key={i.id} ctx={ctx} itemId={i.id} dealId={dealId} editable={editable} onSaved={onSaved} />)}</ul>
        </Section>
      )}
      <ActivityTab ctx={ctx} scope={{ kind: 'deal', id: dealId }} filters={filters} editable={editable} onSaved={onSaved} onSelect={onSelect} list={r.comms} plain tagTo={dealId} />
    </>
  );
}

function TagHere({ ctx, itemId, dealId, editable, onSaved }: { ctx: Ctx; itemId: string; dealId: string; editable: boolean; onSaved: () => void }) {
  const host = useSurfaceHost();
  const [busy, setBusy] = useState(false);
  const i = ctx.book.interactions.find((x) => x.id === itemId);
  if (!i) return null;
  const tag = async () => { setBusy(true); const r = await tagInteraction(host, itemId, [dealId], []); setBusy(false); if (!r.error) onSaved(); };
  return (
    <li className="x-act">
      <div className="x-acthead">
        <span className="x-when"><Derived name="When" how={() => interactionHow(ctx, i)}>{fmtDay(dayOf(i.occurredAt))}</Derived></span>
        <span><span className={`x-kind k-${i.kind}`}>{KIND_LABEL[i.kind] ?? i.kind}</span></span>
        <span className="x-subj"><b>{i.subject}</b><small>{ctx.withWhom(i).slice(0, 4).join(', ')}</small></span>
        {editable && <span><button className="btn btn-sm" disabled={busy} onClick={() => void tag()}>{busy ? <Spinner /> : null}Tag here</button></span>}
      </div>
    </li>
  );
}

/** The deals and facilities with one company, tailored to its relationship types, and its place in each raise. */
export function CompanyDealsTab({ ctx, companyId, onSelect }: { ctx: Ctx; companyId: string; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const dashboards = useMemo(() => companyDealDashboards(ctx, companyId), [ctx, companyId]);
  const types = ctx.relationshipTypes(companyId);
  const lines = (ctx.book.raiseInvestors || []).filter((i) => i.companyId === companyId && i.raiseId && ctx.raise.has(i.raiseId))
    .map((i) => ({ id: i.id, raiseId: i.raiseId as string, line: ctx.raiseRow(i.raiseId as string).lines.find((l) => l.inv.id === i.id) }));
  type L = (typeof lines)[number];
  const raiseCols = useMemo<SurfaceGridColumn<L>[]>(() => [
    { id: 'raise', header: 'Campaign', value: (l) => ctx.nameOf(l.raiseId), minWidth: 200, flex: 2, cell: (l) => <button type="button" className="x-linkbtn" onClick={() => onSelect(`raise:${l.raiseId}`)}>{ctx.nameOf(l.raiseId)}</button> },
    { id: 'stage', header: 'Stage', value: (l) => ctx.listLabel('CRM_RAISE_STAGE', l.line?.stage), minWidth: 130, cell: (l) => <Val id={l.id} domain="RAISE_INVESTOR" code="RAISE_INV_STAGE" name="Stage" value={l.line?.stage} shown={ctx.listLabel('CRM_RAISE_STAGE', l.line?.stage)} /> },
    { id: 'ask', header: 'Our ask', kind: 'number', value: (l) => l.line?.ask ?? null, minWidth: 110, cell: (l) => <Val id={l.id} domain="RAISE_INVESTOR" code="RAISE_INV_ASK" name="Our Ask" value={l.line?.inv.values.RAISE_INV_ASK} shown={fmtMoneyShort(l.line?.ask)} /> },
    { id: 'amount', header: 'Indicated', kind: 'number', value: (l) => l.line?.amount ?? null, minWidth: 110, cell: (l) => <Val id={l.id} domain="RAISE_INVESTOR" code="RAISE_INV_AMOUNT" name="Indicated or Committed" value={l.line?.inv.values.RAISE_INV_AMOUNT} shown={fmtMoneyShort(l.line?.amount)} /> },
    { id: 'comms', header: 'Comms', kind: 'number', value: (l) => ctx.raiseRow(l.raiseId).comms.filter((i) => ctx.companiesOf(i).includes(companyId)).length, minWidth: 90, cell: (l) => { const c = ctx.raiseRow(l.raiseId).comms.filter((i) => ctx.companiesOf(i).includes(companyId)); return <Derived name="Communications" how={() => listHow(ctx, 'Communications with them tagged to the campaign', fmtCount(c.length), 'Interactions tagged to the campaign that are with this company or its people.', c)}>{fmtCount(c.length)}</Derived>; } },
  ], [ctx, companyId, onSelect]);
  return (
    <>
      {dashboards.map((d) => <RoleDashboard key={d.role} ctx={ctx} dash={d} onSelect={onSelect} scope="company" />)}
      {(lines.length > 0 || types.includes('investor')) && (
        <Section title={types.includes('investor') ? 'Campaigns as investor' : 'Campaigns'}>
          <host.Grid<L> rows={lines} columns={raiseCols} rowId={(l) => l.id} height={gridHeight(lines.length, 40, 300)} rowHeight={40} emptyMessage="Not an investor in any campaign." />
        </Section>
      )}
    </>
  );
}
