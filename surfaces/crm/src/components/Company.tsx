'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { ChartFrame, labelStride } from '@tapestrai/ui';
import { saveInteraction } from '../lib/data';
import { dayOf, fmtCount, fmtDay, KIND_LABEL, STATUS_LABEL } from '../lib/format';
import { companyStory, nextActions, seatHolders, touchesByMonth, type PersonAtCompany } from '../lib/metrics';
import { recordHref } from '../lib/routes';
import { coverMatrix, Ctx, fmtMoneyShort, stagedViews } from '../lib/view';
import { bind, Bound, Derived, gridHeight, Nil, Section, Since, Spinner, Status, Tiles, Val } from './common';
import { cadenceHow, interactionHow, listHow, peopleHow, staleHow } from './how';
import { LogTouchForm, SetCompanyValue } from './forms';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The company header: lenses, tier and owner (set in place when missing), exposure, Add task and Add contact. */
export function CompanyHead({ ctx, companyId, editable, onSaved, onTab }: { ctx: Ctx; companyId: string; editable: boolean; onSaved: () => void; onTab: (tab: string, extra?: Record<string, string>) => void }) {
  const host = useSurfaceHost();
  const r = ctx.row(companyId);
  const c = r.company;
  const [task, setTask] = useState(false);
  return (
    <>
      <div className="x-headrow">
        {r.lenses.map((l) => <span key={l} className="x-chip">{ctx.listLabel('CRM_LENS', l)}</span>)}
        {r.roles.includes('BORROWER') && <span className="x-chip">Issuer / borrower</span>}
        {r.reference && !r.roles.includes('BORROWER') && <span className="x-chip quiet">Reference data</span>}
        {r.unscored && <Status text={ctx.listLabel('CRM_COMPANY_STATUS', c.values.COMPANY_STATUS)} tone="breach" target={bind(c.id, 'COMPANY', 'COMPANY_STATUS', 'Status', c.name)} />}
        <span className="x-headfact">Tier {r.tier ? <Val id={c.id} domain="COMPANY" code="COMPANY_COVERAGE_TIER" name="Coverage Tier" value={r.tier} shown={ctx.listLabel('CRM_COVERAGE_TIER', r.tier)} entityName={c.name} /> : editable && !r.reference ? <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_TIER" label="Tier" onSaved={onSaved} /> : <Nil why="No tier" />}</span>
        <span className="x-headfact">Owner {r.owner ? <Val id={c.id} domain="COMPANY" code="COMPANY_COVERAGE_OWNER" name="Coverage Owner" value={c.values.COMPANY_COVERAGE_OWNER} shown={r.owner.name} entityName={c.name} /> : editable ? <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_OWNER" label="Owner" onSaved={onSaved} /> : <Nil why="No owner" />}</span>
        <span className="x-headfact">Exposure <Val id={c.id} domain="COMPANY" code="COMPANY_EXPOSURE" name="Exposure" value={c.values.COMPANY_EXPOSURE} shown={fmtMoneyShort(r.exposure)} entityName={c.name} /></span>
        <span className="x-push x-inline">
          {editable && <button className="btn btn-sm" onClick={() => setTask((v) => !v)}>Add task</button>}
          {editable && <button className="btn btn-sm" onClick={() => onTab('companyContacts', { seat: '-' })}>Add contact</button>}
          <a className="btn btn-sm" href={host.href(recordHref('COMPANY', companyId))}>Open record</a>
        </span>
      </div>
      {task && <TaskForm ctx={ctx} companyId={companyId} onDone={(saved) => { setTask(false); if (saved) onSaved(); }} />}
    </>
  );
}

function TaskForm({ ctx, companyId, onDone }: { ctx: Ctx; companyId: string; onDone: (saved: boolean) => void }) {
  const host = useSurfaceHost();
  const r = ctx.row(companyId);
  const [subject, setSubject] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!subject.trim()) { setError('Write what needs doing.'); return; }
    setBusy(true); setError(null);
    const res = await saveInteraction(host, { kind: 'TASK', subject: subject.trim(), occurredAt: new Date().toISOString(), dueOn: due || null, parties: [{ entityId: companyId, role: 'TAGGED' }], teamMember: r.owner?.email || r.owner?.name || null });
    setBusy(false);
    if (res.error) { setError(res.error); return; }
    onDone(true);
  };
  return (
    <div className="x-detail x-inline">
      <input aria-label="Task" placeholder={`What needs doing with ${r.company.name}`} value={subject} onChange={(e) => setSubject(e.target.value)} />
      <input aria-label="Due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : null}Add task</button>
      <button className="btn btn-sm" disabled={busy} onClick={() => onDone(false)}>Cancel</button>
      {error && <span className="x-dn" role="alert">{error}</span>}
    </div>
  );
}

export function OverviewTab({ ctx, companyId, editable, onSaved, onSelect, onTab }: { ctx: Ctx; companyId: string; editable: boolean; onSaved: () => void; onSelect: (key: string) => void; onTab: (tab: string, extra?: Record<string, string>) => void }) {
  const r = ctx.row(companyId);
  const c = r.company;
  const list = ctx.companyActivity(companyId);
  const k = ctx.companyKpis(companyId);
  const year = ctx.asOf.slice(0, 4);
  const thisYear = list.filter((i) => i.kind !== 'TASK' && dayOf(i.occurredAt).startsWith(year) && dayOf(i.occurredAt) <= ctx.asOf);
  const story = companyStory({ name: c.name, cadence: r.cadence, peopleTouched: r.touched.touched, people: r.touched.of, signal: r.signals[0]?.label ?? null });
  const actions = nextActions({ cadence: r.cadence, primary: r.primary, owner: r.owner?.name ?? null, reference: r.reference, missing: r.missing, signals: r.signals.map((s) => ({ interactionId: s.interactionId, signalType: s.type, label: s.label })) });
  const waiting = stagedViews(ctx).filter((v) => v.companyId === companyId).length;
  const [logging, setLogging] = useState<string | null | false>(false);
  const people = ctx.people(companyId, true).filter((a) => a.contactId && ctx.contact.has(a.contactId));
  return (
    <>
      <div className="x-headline">
        <p className="x-hl"><Derived name="Relationship story" how={() => cadenceHow(ctx, r)}>{story}</Derived></p>
        <p className="x-hlsub">
          {r.owner ? <>Owned by <Bound target={bind(c.id, 'COMPANY', 'COMPANY_COVERAGE_OWNER', 'Coverage Owner', c.name) as never} value={r.owner.name}>{r.owner.name}</Bound>.</> : 'No internal owner yet.'}
          {r.missing.length > 0 && <> Missing: <Derived name="Missing key seats" how={() => seatsHow(ctx, companyId)}>{r.missing.map((s) => s.label).join(', ')}</Derived>.</>}
          {waiting > 0 && <> <button type="button" className="x-linkbtn" onClick={() => onTab('companyInbox')}>{waiting} waiting in Inbox</button>.</>}
        </p>
      </div>
      <Tiles items={[
        { key: 'last', label: 'Last touch', value: <Derived name="Last touch" how={() => cadenceHow(ctx, r)}>{r.last ? fmtDay(dayOf(r.last.at)) : 'never'}</Derived>, note: r.last ? `${KIND_LABEL[r.last.kind] ?? r.last.kind} with ${ctx.nameOf(r.last.viaId)}` : undefined },
        { key: 'past', label: 'Past cadence', tone: r.cadence.pastCadence ? 'bad' : null, value: <Derived name="Past cadence" how={() => cadenceHow(ctx, r)}>{r.cadence.pastCadence ? `${r.cadence.daysPast} days` : r.cadence.scored ? 'on cadence' : 'not scored'}</Derived>, note: r.cadence.tiered ? `${r.cadence.cadence}-day cadence` : 'no tier' },
        { key: 'people', label: 'People touched in 90 days', value: <Derived name="People touched" how={() => peopleHow(ctx, r)}>{`${r.touched.touched} of ${r.touched.of}`}</Derived> },
        { key: 'year', label: `Interactions in ${year}`, value: <Derived name={`Interactions in ${year}`} how={() => listHow(ctx, `${c.name}: interactions in ${year}`, fmtCount(thisYear.length), `Emails, meetings, calls and notes dated in ${year} up to the As Of date.`, thisYear)}>{fmtCount(thisYear.length)}</Derived> },
        { key: 'tasks', label: 'Open tasks', value: <Derived name="Open tasks" how={() => listHow(ctx, 'Open tasks', fmtCount(k.openTasks), 'Tasks with no done date.', list.filter((i) => i.kind === 'TASK' && !i.doneAt))}>{fmtCount(k.openTasks)}</Derived>, note: k.nextTaskDue ? `next due ${fmtDay(k.nextTaskDue)}` : undefined },
      ]} />
      <Section title="Next best actions">
        {actions.length ? (
          <ul className="x-actions">
            {actions.map((a) => (
              <li key={a.kind}>
                {a.kind === 'CALL' && <><span>Call <button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${a.contactId}`)}>{a.contactName}</button>, the primary contact: {a.daysPast} days past cadence.</span>{editable && <button className="btn btn-sm" onClick={() => setLogging(a.contactId)}>Log touch</button>}</>}
                {a.kind === 'OWNER' && <><span>Assign an owner.</span>{editable && <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_OWNER" label="Owner" onSaved={onSaved} />}</>}
                {a.kind === 'TIER' && <><span>Set a tier so it is scored.</span>{editable && <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_TIER" label="Tier" onSaved={onSaved} />}</>}
                {a.kind === 'SEAT' && <><span>No one on file for {a.seatLabel}.</span>{editable && <button className="btn btn-sm" onClick={() => onTab('companyContacts', { seat: a.seat })}>Add contact</button>}</>}
                {a.kind === 'SIGNAL' && <span>{a.label}: add a task from it under Activity.</span>}
              </li>
            ))}
          </ul>
        ) : <p className="x-empty">Nothing urgent.</p>}
      </Section>
      {editable && (logging !== false
        ? <LogTouchForm ctx={ctx} companyId={companyId} contactId={logging} onDone={(saved) => { setLogging(false); if (saved) onSaved(); }} />
        : <div className="x-toolbar"><button className="btn btn-sm btn-primary" onClick={() => setLogging(null)}>Log a touch</button></div>)}
      <Section title="Recent activity" aside={<button type="button" className="x-linkbtn" onClick={() => onTab('activity')}>See all</button>}>
        {list.length ? (
          <ul className="x-list x-recent">
            {list.slice(0, 4).map((i) => <li key={i.id}><Derived name="Interaction" how={() => interactionHow(ctx, i)}>{fmtDay(dayOf(i.occurredAt))}</Derived> · <span className={`x-kind k-${i.kind}`}>{KIND_LABEL[i.kind] ?? i.kind}</span> {i.subject}{ctx.withWhom(i).length ? <small> · {ctx.withWhom(i).slice(0, 3).join(', ')}</small> : null}</li>)}
          </ul>
        ) : <p className="x-empty">Nothing logged with them yet.</p>}
      </Section>
      <Section title="People" aside={<button type="button" className="x-linkbtn" onClick={() => onTab('companyContacts')}>See all</button>}>
        {people.length ? (
          <ul className="x-list">
            {people.slice(0, 4).map((a) => { const s = ctx.contactStale(a.contactId as string); return <li key={a.id} className="x-personline"><button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${a.contactId}`)}>{ctx.nameOf(a.contactId)}</button>{a.values.CRM_AFF_TITLE && <span>, <Val id={a.id} domain="CONTACT_AFFILIATION" code="CRM_AFF_TITLE" name="Title" value={a.values.CRM_AFF_TITLE} entityName={a.name} /></span>} <Since days={s.days} how={() => staleHow(ctx, s, companyId, ctx.nameOf(a.contactId))} /></li>; })}
          </ul>
        ) : <p className="x-empty">Nobody recorded at this company yet.</p>}
      </Section>
    </>
  );
}

function seatsHow(ctx: Ctx, companyId: string) {
  const r = ctx.row(companyId);
  return {
    title: `${r.company.name}: key seats`, value: r.missing.length ? `${r.missing.length} missing` : 'all filled',
    formula: 'A seat is filled when a person now at the company, not left or do not contact, has one of its roles or a title with one of its words.',
    rows: ctx.seats.map((s) => ({ label: s.label, sub: s.words.slice(0, 6).join(', '), value: seatHolders(r.people, s).map((p) => ctx.nameOf(p.id)).join(', ') || 'missing' })),
  };
}

// ---------------------------------------------------------------------------
// Company: Coverage
// ---------------------------------------------------------------------------

interface TheirRow extends PersonAtCompany { cells: Map<string, number> }

export function CompanyCoverageTab({ ctx, companyId, editable, onSaved, onSelect, onTab }: { ctx: Ctx; companyId: string; editable: boolean; onSaved: () => void; onSelect: (key: string) => void; onTab: (tab: string, extra?: Record<string, string>) => void }) {
  const host = useSurfaceHost();
  const r = ctx.row(companyId);
  const m = useMemo(() => coverMatrix(ctx, [r]), [ctx, r]);
  const touches = useMemo(() => ctx.companyActivity(companyId).filter((i) => i.kind !== 'TASK'), [ctx, companyId]);
  // Their people by our people: days since each of us was on a touch with each of them.
  const theirs: TheirRow[] = useMemo(() => r.people.map((p) => {
    const cells = new Map<string, number>();
    for (const i of touches) {
      if (!i.parties.some((x) => x.entityId === p.id)) continue;
      const us = ctx.ourPerson(i);
      if (!us) continue;
      const d = Math.max(0, Math.round((Date.parse(`${ctx.asOf}T00:00:00Z`) - Date.parse(`${dayOf(i.occurredAt)}T00:00:00Z`)) / 86400000));
      if (!cells.has(us.key) || d < (cells.get(us.key) as number)) cells.set(us.key, d);
    }
    return { ...p, cells };
  }), [ctx, r, touches]);
  const columns = useMemo<SurfaceGridColumn<TheirRow>[]>(() => [
    { id: 'name', header: 'Their person', value: (p) => ctx.nameOf(p.id), minWidth: 200, flex: 2, cell: (p) => <span className="x-name"><button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${p.id}`)}>{ctx.nameOf(p.id)}</button>{p.title && <small>{p.title}</small>}</span> },
    ...m.team.map((t): SurfaceGridColumn<TheirRow> => ({
      id: `t-${t.key}`, header: t.initials, kind: 'number', minWidth: 76, value: (p) => p.cells.get(t.key) ?? null,
      cell: (p) => <Derived name={`${t.name} with ${ctx.nameOf(p.id)}`} how={() => listHow(ctx, `${t.name} with ${ctx.nameOf(p.id)}`, p.cells.has(t.key) ? `${p.cells.get(t.key)} days` : 'never', `Touches with ${ctx.nameOf(p.id)} credited to ${t.name}; days since the latest.${r.owner?.key === t.key ? ' They own the company.' : ''}`, touches.filter((i) => i.parties.some((x) => x.entityId === p.id) && ctx.ourPerson(i)?.key === t.key))}><span className="x-cell">{r.owner?.key === t.key && <span className="x-dot" title="Owner" />}{p.cells.has(t.key) ? `${p.cells.get(t.key)}d` : '—'}</span></Derived>,
    })),
    { id: 'last', header: 'Last touch', kind: 'number', value: (p) => (p.lastTouch ? 0 : null), minWidth: 110, cell: (p) => { const s = ctx.contactStale(p.id); return <Since days={s.days} how={() => staleHow(ctx, s, companyId, ctx.nameOf(p.id))} />; } },
  ], [ctx, m.team, r, touches, companyId, onSelect]);
  const months = touchesByMonth(touches.map((i) => dayOf(i.occurredAt)), ctx.asOf);
  const c = r.cadence;
  return (
    <>
      <div className="x-gaugebox">
        <ChartFrame label={`${r.company.name}: days since the last touch against its cadence`} height={56}>
          {({ width }) => {
            const scaleMax = Math.max(c.cadence * 1.5, (c.daysSince ?? 0) * 1.1, 30);
            const x = (v: number) => 1 + (Math.min(v, scaleMax) / scaleMax) * (width - 2);
            return (
              <g>
                <rect x={1} y={12} width={width - 2} height={16} rx={4} className="x-seg-bg" />
                {c.daysSince != null && <rect x={1} y={12} width={Math.max(2, x(c.daysSince) - 1)} height={16} rx={4} className={c.pastCadence ? 'x-gauge-bad' : c.dueSoon ? 'x-gauge-warn' : 'x-gauge-ok'} />}
                {c.tiered && <><line x1={x(c.cadence)} x2={x(c.cadence)} y1={6} y2={34} className="x-target" /><text x={x(c.cadence)} y={48} textAnchor="middle" className="x-charttext">{c.cadence}-day cadence</text></>}
                <text x={1} y={48} className="x-charttext">0</text>
              </g>
            );
          }}
        </ChartFrame>
        <p className="x-hlsub">
          <Derived name="Days since the last touch" how={() => cadenceHow(ctx, r)}>{c.daysSince == null ? 'Never touched' : `${c.daysSince} days since the last touch`}</Derived>
          {' · '}<Derived name="People touched" how={() => peopleHow(ctx, r)}>{`${r.touched.touched} of ${r.touched.of} people touched in 90 days`}</Derived>
          {' · '}{c.scored ? STATUS_LABEL[c.pastCadence ? 'STALE' : c.dueSoon ? 'DUE' : 'CURRENT'] : 'Not scored'}
          {editable && !r.tier && !r.reference && <> · <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_TIER" label="Tier" onSaved={onSaved} /></>}
          {editable && !r.owner && <> · <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_OWNER" label="Owner" onSaved={onSaved} /></>}
        </p>
      </div>
      <Section title="Who covers whom" aside="Days since each of our people touched each of theirs; the dot marks the owner">
        <host.Grid<TheirRow> rows={theirs} columns={columns} rowId={(p) => p.id} height={gridHeight(theirs.length, 44, 400)} rowHeight={44} emptyMessage="Nobody recorded at this company yet." />
      </Section>
      <Section title="Key seats">
        <ul className="x-seats">
          {ctx.seats.map((s) => {
            const holders = seatHolders(r.people, s);
            return (
              <li key={s.code} className={holders.length ? undefined : 'missing'}>
                <Derived name={`${s.label} seat`} how={() => seatsHow(ctx, companyId)}><b>{s.label}</b></Derived>
                {holders.length
                  ? <span>{holders.map((h, n) => <span key={h.id}>{n > 0 && ', '}<button type="button" className="x-linkbtn" onClick={() => onSelect(`contact:${h.id}`)}>{ctx.nameOf(h.id)}</button></span>)}</span>
                  : editable ? <button className="btn btn-sm" onClick={() => onTab('companyContacts', { seat: s.code })}>Add contact</button> : <span className="x-nil">missing</span>}
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title="Touches by month" aside={`The year to ${fmtDay(ctx.asOf)}`}>
        <div className="x-chartbox">
          <ChartFrame label="Touches by month" ratio={0.22} min={160} max={220}>
            {({ width, height }) => {
              const max = Math.max(1, ...months.map((x) => x.count));
              const left = 28; const bottom = 22; const top = 10;
              const bw = (width - left) / months.length;
              const stride = labelStride(bw, 34);
              const h = (v: number) => ((height - bottom - top) * v) / max;
              return (
                <g>
                  <line x1={left} x2={width} y1={height - bottom} y2={height - bottom} className="x-axis" />
                  <text x={left - 6} y={top + 4} textAnchor="end" className="x-charttext">{max}</text>
                  {months.map((mo, n) => {
                    const barW = Math.min(28, bw * 0.6);
                    const x = left + n * bw + (bw - barW) / 2;
                    const list = touches.filter((i) => dayOf(i.occurredAt).startsWith(mo.month) && dayOf(i.occurredAt) <= ctx.asOf);
                    return (
                      <g key={mo.month} className="x-derived" data-derived="Touches in the month" onContextMenu={(e) => { e.preventDefault(); host.inspectDerived({ title: `Touches in ${mo.month}`, value: String(mo.count), formula: 'Emails, meetings, calls and notes with the company or its people dated in the month.', rows: list.slice(0, 40).map((i) => ({ label: i.subject, sub: KIND_LABEL[i.kind], value: fmtDay(dayOf(i.occurredAt)) })) }); }}>
                        <title>{`${mo.month}: ${mo.count} touches`}</title>
                        <rect x={x} y={height - bottom - h(mo.count)} width={barW} height={Math.max(mo.count ? 2 : 0, h(mo.count))} className="x-col" />
                        {n % stride === 0 && <text x={x + barW / 2} y={height - 6} textAnchor="middle" className="x-charttext">{MONTHS[Number(mo.month.slice(5)) - 1]}</text>}
                      </g>
                    );
                  })}
                </g>
              );
            }}
          </ChartFrame>
        </div>
      </Section>
    </>
  );
}
