'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { tagInteraction } from '../lib/data';
import { dayOf, fmtCount, fmtDay, KIND_LABEL } from '../lib/format';
import { daysSinceTouch } from '../lib/metrics';
import { recordHref } from '../lib/routes';
import { Ctx, fmtMoneyShort, untagged, type DealRow, type Filters } from '../lib/view';
import { bind, Derived, gridHeight, Nil, Section, Since, Spinner, Tiles, Val } from './common';
import { interactionHow, listHow } from './how';
import { ActivityTab } from './ActivityTab';

const dealVal = (r: DealRow, code: string, name: string, shown?: string) =>
  <Val id={r.deal.id} domain="DEAL" code={code} name={name} value={r.deal.values[code]} shown={shown} entityName={r.deal.name} />;

export function DealsTab({ ctx, onSelect, onActivity }: { ctx: Ctx; onSelect: (key: string) => void; onActivity: (tag: string) => void }) {
  const host = useSurfaceHost();
  const [sort, setSort] = host.useQueryParam('dsort');
  const rows = useMemo(() => ctx.crmDeals().map((d) => ctx.dealRow(d.id)), [ctx]);
  const open = rows.filter((r) => r.open);
  const loose = untagged(ctx, 30);
  const comms = rows.flatMap((r) => r.comms);
  const columns = useMemo(() => dealColumns(ctx, onSelect), [ctx, onSelect]);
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
          groupBy={{ key: (r) => (r.open ? 'OPEN' : 'DONE'), label: (k) => (k === 'OPEN' ? 'Open' : 'Funded or closed'), order: ['OPEN', 'DONE'] }}
          search={{ placeholder: 'Find a deal or counterparty', noun: ['deal', 'deals'] }}
          height={gridHeight(rows.length + 3, 44)} rowHeight={44}
          emptyMessage="No deal has a company in the CRM yet. A deal's issuer and sponsor give it its counterparties once they have their companies (Setup)."
        />
      </Section>
    </>
  );
}

function dealColumns(ctx: Ctx, onSelect: (key: string) => void): SurfaceGridColumn<DealRow>[] {
  return [
    { id: 'deal', header: 'Deal', value: (r) => r.deal.name, minWidth: 200, flex: 2, cell: (r) => <button type="button" className="x-linkbtn" onClick={() => onSelect(`deal:${r.deal.id}`)}>{r.deal.name}</button> },
    {
      id: 'cp', header: 'Counterparty', value: (r) => r.deal.companyIds.map((id) => ctx.nameOf(id)).join(', '), minWidth: 180, flex: 2,
      cell: (r) => (r.deal.companyIds.length ? <span>{r.deal.companyIds.map((id, n) => <span key={id}>{n > 0 && ', '}<button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${id}`)}>{ctx.nameOf(id)}</button></span>)}</span> : <Nil why="No company yet" />),
    },
    { id: 'stage', header: 'Stage', value: (r) => r.stageLabel, minWidth: 130, cell: (r) => <span className="x-stage">{dealVal(r, 'DEAL_STAGE', 'Stage', r.stageLabel)}</span> },
    { id: 'size', header: 'Size', kind: 'number', value: (r) => r.size, minWidth: 100, cell: (r) => dealVal(r, 'DEAL_FACILITY_SIZE', 'Facility Size', fmtMoneyShort(r.size)) },
    { id: 'owner', header: 'Owner', value: (r) => r.owner, minWidth: 130, cell: (r) => dealVal(r, 'DEAL_TEAM', 'Deal Team') },
    { id: 'comms', header: 'Comms', kind: 'number', value: (r) => r.comms.length, minWidth: 90, cell: (r) => <Derived name="Communications" how={() => listHow(ctx, `${r.deal.name}: communications`, fmtCount(r.comms.length), 'Interactions tagged to the deal.', r.comms)}>{fmtCount(r.comms.length)}</Derived> },
    { id: 'last', header: 'Last comm', kind: 'number', value: (r) => (r.lastComm ? daysSinceTouch(dayOf(r.lastComm), ctx.asOf) : null), minWidth: 110, cell: (r) => <Since days={r.lastComm ? daysSinceTouch(dayOf(r.lastComm), ctx.asOf) : null} how={() => listHow(ctx, `${r.deal.name}: last communication`, r.lastComm ? fmtDay(dayOf(r.lastComm)) : 'none', 'The latest interaction tagged to the deal.', r.comms.slice(0, 1))} /> },
    { id: 'next', header: 'Next step', value: (r) => r.nextStep, minWidth: 200, flex: 2, cell: (r) => (r.nextStep ? <span className="x-name">{dealVal(r, 'DEAL_NEXT_STEP', 'Next Step')}{r.nextStepDue && <small>by {dealVal(r, 'DEAL_NEXT_STEP_DUE', 'Next Step Due', fmtDay(r.nextStepDue))}</small>}</span> : <Nil why="No next step set" />) },
  ];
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
          <dt>Counterparty</dt><dd>{r.deal.companyIds.length ? r.deal.companyIds.map((id, n) => <span key={id}>{n > 0 && ', '}<button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${id}`)}>{ctx.nameOf(id)}</button></span>) : <Nil />}</dd>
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

/** The deals with one company and its place in each raise. */
export function CompanyDealsTab({ ctx, companyId, onSelect }: { ctx: Ctx; companyId: string; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const deals = useMemo(() => (ctx.book.deals || []).filter((d) => d.companyIds.includes(companyId)).map((d) => ctx.dealRow(d.id)), [ctx, companyId]);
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
  const columns = useMemo(() => dealColumns(ctx, onSelect).filter((c) => c.id !== 'cp'), [ctx, onSelect]);
  return (
    <>
      <Section title="Deals">
        <host.Grid<DealRow> rows={deals} columns={columns} rowId={(r) => r.deal.id} height={gridHeight(deals.length, 44, 360)} rowHeight={44} emptyMessage="No deal with this company: it is not the issuer's or sponsor's company on any deal." />
      </Section>
      <Section title="Campaigns">
        <host.Grid<L> rows={lines} columns={raiseCols} rowId={(l) => l.id} height={gridHeight(lines.length, 40, 300)} rowHeight={40} emptyMessage="Not an investor in any campaign." />
      </Section>
    </>
  );
}
