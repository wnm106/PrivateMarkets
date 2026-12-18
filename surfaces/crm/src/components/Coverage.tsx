'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { decideSignal } from '../lib/data';
import { dayOf, fmtCount, fmtDay, fmtPct, KIND_LABEL } from '../lib/format';
import { coverageHeadline } from '../lib/metrics';
import {
  attentionRows, coverageTotals, coverMatrix, Ctx, fmtMoneyShort, lensRows, NO_OWNER, teamLoad,
  type AttentionRow, type CompanyRow, type Filters, type LensRow, type SignalView,
} from '../lib/view';
import { Bar, bind, Bound, Derived, gridHeight, Nil, Section, Since, Spinner, Tiles, Val } from './common';
import { cadenceHow, companiesHow, listHow, peopleHow } from './how';
import { LogTouchForm, SetCompanyValue } from './forms';

type Mode = 'attention' | 'onCadence' | 'past' | 'due' | 'touched' | 'awaiting';
const MODE_TITLE: Record<Mode, string> = {
  attention: 'Needs attention', onCadence: 'Tiered and on cadence', past: 'Past cadence', due: 'Due in the next 14 days', touched: 'Touched in 90 days', awaiting: 'Awaiting a tier',
};
const REASON: Record<string, string> = { PAST_CADENCE: 'Past cadence', SIGNAL: 'Signal', LIVE_DEAL: 'Live deal' };

interface Props {
  ctx: Ctx; filters: Filters; editable: boolean; onSaved: () => void;
  onSelect: (key: string) => void; onFilter: (f: Partial<Filters>) => void;
}

export function CoverageTab({ ctx, filters, editable, onSaved, onSelect, onFilter }: Props) {
  const host = useSurfaceHost();
  const [modeParam, setMode] = host.useQueryParam('queue');
  const mode = (modeParam && modeParam in MODE_TITLE ? modeParam : 'attention') as Mode;
  const [logFor, setLogFor] = useState<string | null>(null);
  const rows = useMemo(() => ctx.filtered(filters), [ctx, filters]);
  const t = coverageTotals(ctx, rows, filters);
  const queue = useMemo(() => attentionRows(ctx, rows), [ctx, rows]);
  const scored = rows.filter((r) => r.cadence.scored);
  const sets: Record<Mode, CompanyRow[]> = {
    attention: queue,
    onCadence: scored.filter((r) => !r.cadence.pastCadence),
    past: queue.filter((r) => r.cadence.pastCadence),
    due: scored.filter((r) => r.cadence.dueSoon),
    touched: rows.filter((r) => r.touches90 > 0),
    awaiting: rows.filter((r) => r.cadence.awaitingTier),
  };
  const top = queue.find((r) => r.cadence.pastCadence);
  const headline = coverageHeadline({
    top: top ? { name: top.company.name, tierLabel: top.tier ? ctx.listLabel('CRM_COVERAGE_TIER', top.tier) : null, roleLabel: ctx.leadRole(top.company.id) ? ctx.listLabel('CRM_COMPANY_ROLE', ctx.leadRole(top.company.id)) : null, daysPast: top.cadence.daysPast ?? 0 } : null,
    awaitingTier: t.awaitingTier, scored: t.scored, companies: t.companies,
  });
  const touches = ctx.activityFor({ kind: 'firm' }, filters).filter((i) => i.kind !== 'TASK');
  const pick = (m: Mode) => setMode(m === mode || m === 'attention' ? null : m);
  const signals = ctx.signals().filter((s) => s.status === 'NEW' && s.companyIds.some((id) => rows.some((r) => r.company.id === id))).slice(0, 3);
  const how = (m: Mode, formula: string) => () => companiesHow(ctx, MODE_TITLE[m], formula, sets[m]);

  return (
    <>
      <div className="x-headline" role="region" aria-label="Headline">
        <p className="x-hl"><Derived name="Headline" how={() => companiesHow(ctx, 'Headline', 'The scored company furthest past cadence in the Needs attention order (lowest tier number first), then how many companies under a lens have no tier.', top ? [top, ...sets.awaiting] : sets.awaiting)}>{headline}</Derived></p>
        <p className="x-hlsub">
          <Derived name="Interactions in 30 days" how={() => listHow(ctx, 'Interactions in 30 days', fmtCount(t.interactions30), 'Emails, meetings, calls and notes with the companies shown, in the 30 days to the As Of date.', ctx.within(touches, 30))}>{fmtCount(t.interactions30)}</Derived> interactions in 30 days,{' '}
          <Derived name="Interactions in 90 days" how={() => listHow(ctx, 'Interactions in 90 days', fmtCount(t.interactions90), 'Emails, meetings, calls and notes with the companies shown, in the 90 days to the As Of date.', ctx.within(touches, 90))}>{fmtCount(t.interactions90)}</Derived> in 90;{' '}
          <Derived name="Share touched in 90 days" how={how('touched', 'Companies with a touch in the 90 days to the As Of date, over all companies shown.')}>{t.companies ? fmtPct(t.touched90 / t.companies) : '—'}</Derived> of companies touched in 90 days.
          {t.allPastUntouched && ' None of the people at the past-cadence companies has been touched in 90 days.'}
        </p>
        <div className="x-hlacts">
          {t.past > 0 && <button className="btn btn-sm btn-primary" onClick={() => setMode('past')}>Review {t.past} past cadence</button>}
          {t.awaitingTier > 0 && <button className="btn btn-sm" onClick={() => setMode('awaiting')}>Assign tiers to {t.awaitingTier}</button>}
        </div>
      </div>

      {signals.length > 0 && <SignalsSection ctx={ctx} signals={signals} editable={editable} onSaved={onSaved} onSelect={onSelect} />}

      <Tiles items={[
        { key: 'onCadence', label: 'Tiered and on cadence', on: mode === 'onCadence', onPick: () => pick('onCadence'), value: <Derived name="Tiered and on cadence" how={how('onCadence', 'Scored companies (tiered, under a lens, not do not contact) whose days since the last touch are within their cadence, of all scored companies.')}>{`${fmtCount(t.onCadence)} of ${fmtCount(t.scored)}`}</Derived> },
        { key: 'past', label: 'Past cadence', tone: t.past ? 'bad' : null, on: mode === 'past', onPick: () => pick('past'), value: <Derived name="Past cadence" how={how('past', 'Scored companies with more days since the last touch than their cadence. Never-contacted companies are counted under Never contacted, not here.')}>{fmtCount(t.past)}</Derived> },
        { key: 'due', label: 'Due in next 14 days', tone: t.dueSoon ? 'warn' : null, on: mode === 'due', onPick: () => pick('due'), value: <Derived name="Due in the next 14 days" how={how('due', 'Scored companies on cadence that reach it within 14 days.')}>{fmtCount(t.dueSoon)}</Derived> },
        { key: 'touched', label: 'Touched in 90 days', on: mode === 'touched', onPick: () => pick('touched'), value: <Derived name="Touched in 90 days" how={how('touched', 'Companies with at least one email, meeting, call or note, with them or their people, in the 90 days to the As Of date.')}>{fmtCount(t.touched90)}</Derived>, note: t.companies ? `${fmtPct(t.touched90 / t.companies)} of ${fmtCount(t.companies)}` : undefined },
        { key: 'awaiting', label: 'Awaiting a tier', on: mode === 'awaiting', onPick: () => pick('awaiting'), value: <Derived name="Awaiting a tier" how={how('awaiting', 'Companies under a lens with no coverage tier. They are never past cadence until they have one.')}>{fmtCount(t.awaitingTier)}</Derived> },
      ]} />

      <Section title="Coverage by lens">
        <LensGrid ctx={ctx} owner={filters.owner} lens={filters.lens} onFilter={onFilter} />
      </Section>

      {logFor && <LogTouchForm ctx={ctx} companyId={logFor} onDone={(saved) => { setLogFor(null); if (saved) onSaved(); }} />}

      <Section title={MODE_TITLE[mode]} aside={mode !== 'attention' ? <button type="button" className="x-linkbtn" onClick={() => setMode(null)}>Back to Needs attention</button> : 'Past cadence, open signals and live deals'}>
        <QueueGrid ctx={ctx} rows={mode === 'attention' ? queue : sets[mode].map((r) => queue.find((q) => q.id === r.company.id) ?? { ...r, id: r.company.id, openSignals: r.signals.length, reasons: [] })} editable={editable} onSaved={onSaved} onSelect={onSelect} onLog={setLogFor} />
      </Section>
    </>
  );
}

function SignalsSection({ ctx, signals, editable, onSaved, onSelect }: { ctx: Ctx; signals: SignalView[]; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  return (
    <Section title="Signals this week">
      <ul className="x-signals">
        {signals.map((s) => <SignalRow key={`${s.interactionId}|${s.type}`} ctx={ctx} s={s} editable={editable} onSaved={onSaved} onSelect={onSelect} />)}
      </ul>
    </Section>
  );
}

export function SignalRow({ ctx, s, editable, onSaved, onSelect }: { ctx: Ctx; s: SignalView; editable: boolean; onSaved: () => void; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const i = ctx.book.interactions.find((x) => x.id === s.interactionId);
  const act = async (action: 'TASK' | 'DISMISS') => {
    setBusy(true); setError(null);
    const company = s.companyIds[0] ?? null;
    const owner = company ? ctx.row(company).owner : null;
    const r = await decideSignal(host, {
      interactionId: s.interactionId, signalType: s.type, action,
      task: action === 'TASK' ? { subject: `${s.label}: ${s.subject}`.slice(0, 160), companyId: company, teamMember: owner?.email || owner?.name || null } : null,
    });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onSaved();
  };
  return (
    <li className="x-signal">
      <span className="x-chip">{s.chip}</span>
      <span className="x-sigtext">
        <Derived name="Signal" how={() => ({ title: s.label, value: fmtDay(dayOf(s.at)), formula: `Found in the ${KIND_LABEL[i?.kind ?? ''] ?? 'interaction'} "${s.subject}" by a phrase the ${s.label} signal type lists. A task is made only when someone chooses Add task.`, rows: (i?.parties || []).filter((p) => !p.internal).slice(0, 8).map((p) => ({ label: ctx.partyName(p), value: p.role.toLowerCase() })) })}><b>{s.label}</b></Derived>
        <small>{fmtDay(dayOf(s.at))} · {s.subject} · {s.companyIds.map((id, n) => <span key={id}>{n > 0 && ', '}<button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${id}`)}>{ctx.nameOf(id)}</button></span>)}</small>
      </span>
      {editable && (
        <span className="x-inline">
          <button className="btn btn-sm" disabled={busy} onClick={() => void act('TASK')}>{busy ? <Spinner /> : null}Add task</button>
          <button className="btn btn-sm" disabled={busy} onClick={() => void act('DISMISS')}>Dismiss</button>
        </span>
      )}
      {error && <span className="x-dn" role="alert">{error}</span>}
    </li>
  );
}

function LensGrid({ ctx, owner, lens, onFilter }: { ctx: Ctx; owner: string | null; lens: string | null; onFilter: (f: Partial<Filters>) => void }) {
  const host = useSurfaceHost();
  const rows = useMemo(() => lensRows(ctx, owner), [ctx, owner]);
  const columns = useMemo<SurfaceGridColumn<LensRow>[]>(() => [
    { id: 'lens', header: 'Lens', value: (r) => r.label, minWidth: 150, flex: 1, cell: (r) => <button type="button" className={`x-linkbtn${lens === r.code ? ' x-strong' : ''}`} aria-pressed={lens === r.code} onClick={() => onFilter({ lens: lens === r.code ? null : r.code })}>{r.label}</button> },
    { id: 'companies', header: 'Companies', kind: 'number', value: (r) => r.totals.companies, minWidth: 110, cell: (r) => <Derived name="Companies" how={() => companiesHow(ctx, `${r.label}: companies`, 'Companies with a role in this lens, or the lens set on them.', r.rows)}>{fmtCount(r.totals.companies)}</Derived> },
    { id: 'touched', header: 'Touched in 90 days', value: (r) => (r.totals.companies ? r.totals.touched90 / r.totals.companies : null), kind: 'number', minWidth: 170, cell: (r) => <Derived name="Touched in 90 days" how={() => companiesHow(ctx, `${r.label}: touched in 90 days`, 'Companies in the lens with a touch in the 90 days to the As Of date.', r.rows.filter((x) => x.touches90 > 0), (x) => `${x.touches90} touches`)}><span className="x-barcell"><Bar share={r.totals.companies ? r.totals.touched90 / r.totals.companies : null} />{`${r.totals.touched90} of ${r.totals.companies}`}</span></Derived> },
    { id: 'past', header: 'Past cadence', kind: 'number', value: (r) => r.totals.past, minWidth: 120, cell: (r) => <Derived name="Past cadence" how={() => companiesHow(ctx, `${r.label}: past cadence`, 'Scored companies in the lens past their cadence.', r.rows.filter((x) => x.cadence.pastCadence), (x) => `${x.cadence.daysPast} days past`)}><span className={r.totals.past ? 'x-dn' : undefined}>{fmtCount(r.totals.past)}</span></Derived> },
    { id: 'awaiting', header: 'Awaiting tier', kind: 'number', value: (r) => r.totals.awaitingTier, minWidth: 120, cell: (r) => <Derived name="Awaiting a tier" how={() => companiesHow(ctx, `${r.label}: awaiting a tier`, 'Companies in the lens with no coverage tier.', r.rows.filter((x) => x.cadence.awaitingTier))}>{fmtCount(r.totals.awaitingTier)}</Derived> },
    { id: 'last', header: 'Last touch', value: (r) => r.lastTouch, minWidth: 120, cell: (r) => <Derived name="Last touch" how={() => companiesHow(ctx, `${r.label}: last touch`, 'The latest touch with any company in the lens.', [...r.rows].filter((x) => x.last).sort((a, b) => String(b.last?.at).localeCompare(String(a.last?.at))).slice(0, 10), (x) => fmtDay(dayOf(x.last?.at)))}>{r.lastTouch ? fmtDay(dayOf(r.lastTouch)) : 'never'}</Derived> },
    { id: 'story', header: 'The story', value: (r) => r.story, minWidth: 240, flex: 3, cell: (r) => <Derived className="x-wrap" name="The story" how={() => ({ title: `${r.label}: the story`, value: r.story, formula: 'Each lens leads with its own figure: issuers and borrowers and sponsors the deals with them, investors the next close and how many of its investors were touched, lenders the exposure and how much of it is past cadence.' })}>{r.story || '—'}</Derived> },
  ], [ctx, lens, onFilter]);
  return <host.Grid<LensRow> rows={rows} columns={columns} rowId={(r) => r.code} height={gridHeight(rows.length, 40, 260)} rowHeight={40} emptyMessage="No lens is set up." />;
}

function QueueGrid({ ctx, rows, editable, onSaved, onSelect, onLog }: { ctx: Ctx; rows: AttentionRow[]; editable: boolean; onSaved: () => void; onSelect: (key: string) => void; onLog: (id: string) => void }) {
  const host = useSurfaceHost();
  const [sort, setSort] = host.useQueryParam('qsort');
  const columns = useMemo<SurfaceGridColumn<AttentionRow>[]>(() => [
    {
      id: 'company', header: 'Company', value: (r) => r.company.name, minWidth: 190, flex: 2, searchText: (r) => r.primary?.name ?? '',
      cell: (r) => <span className="x-name"><button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${r.company.id}`)}>{r.company.name}</button>{r.primary && <small><button type="button" className="x-linkbtn x-quiet" onClick={() => onSelect(`contact:${r.primary?.id}`)}>{r.primary.name}</button></small>}</span>,
    },
    {
      id: 'tier', header: 'Tier', value: (r) => r.tierRank, kind: 'number', minWidth: 100,
      cell: (r) => (r.tier ? <Val id={r.company.id} domain="COMPANY" code="COMPANY_COVERAGE_TIER" name="Coverage Tier" value={r.tier} shown={ctx.listLabel('CRM_COVERAGE_TIER', r.tier)} entityName={r.company.name} />
        : editable && !r.reference ? <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_TIER" label="Tier" onSaved={onSaved} /> : <Nil why="No tier" />),
    },
    {
      id: 'owner', header: 'Owner', value: (r) => r.owner?.name ?? null, minWidth: 136,
      cell: (r) => (r.owner ? <Val id={r.company.id} domain="COMPANY" code="COMPANY_COVERAGE_OWNER" name="Coverage Owner" value={r.company.values.COMPANY_COVERAGE_OWNER} shown={r.owner.name} entityName={r.company.name} />
        : editable ? <SetCompanyValue ctx={ctx} row={r} code="COMPANY_COVERAGE_OWNER" label="Owner" onSaved={onSaved} /> : <Nil why="No owner" />),
    },
    { id: 'last', header: 'Last touch', value: (r) => r.cadence.daysSince, kind: 'number', minWidth: 100, cell: (r) => <Since days={r.cadence.daysSince} how={() => cadenceHow(ctx, r)} /> },
    {
      id: 'past', header: 'Past cadence', value: (r) => r.cadence.daysPast, kind: 'number', minWidth: 140,
      cell: (r) => <Derived name="Past cadence" how={() => cadenceHow(ctx, r)}><span className="x-barcell">{r.cadence.pastCadence ? <><Bar share={Math.min(1, (r.cadence.daysPast ?? 0) / r.cadence.cadence)} tone="bad" />{`${r.cadence.daysPast} days`}</> : r.cadence.tiered ? 'on cadence' : 'no tier'}</span></Derived>,
    },
    { id: 'exposure', header: 'Exposure', value: (r) => r.exposure, kind: 'number', minWidth: 100, cell: (r) => <Val id={r.company.id} domain="COMPANY" code="COMPANY_EXPOSURE" name="Exposure" value={r.company.values.COMPANY_EXPOSURE} shown={fmtMoneyShort(r.exposure)} entityName={r.company.name} /> },
    {
      id: 'why', header: 'Why', value: (r) => r.reasons.map((x) => REASON[x]).join(', '), minWidth: 120,
      cell: (r) => <Derived className="x-wrap" name="Why it surfaced" how={() => ({ title: `${r.company.name}: why it is here`, value: r.reasons.map((x) => REASON[x]).join(', ') || 'In the set chosen', formula: 'Past cadence, an open signal on a touch with it, or a live deal with it.', rows: [...r.signals.map((s) => ({ label: s.label, sub: s.subject, value: fmtDay(dayOf(s.at)) })), ...r.liveDeals.map((d) => ({ label: d.name, value: 'live deal' }))] })}>{r.reasons.map((x) => REASON[x]).join(', ') || '—'}</Derived>,
    },
    {
      id: 'act', header: '', value: () => null, minWidth: 104,
      cell: (r) => (editable && r.cadence.pastCadence ? <button className="btn btn-sm" onClick={() => onLog(r.company.id)}>Log touch</button> : <button className="btn btn-sm" onClick={() => onSelect(`company:${r.company.id}`)}>Open</button>),
    },
  ], [ctx, editable, onSaved, onSelect, onLog]);
  return (
    <host.Grid<AttentionRow>
      rows={rows} columns={columns} rowId={(r) => r.id} sort={[sort, setSort]}
      search={{ placeholder: 'Find a company or person', noun: ['company', 'companies'] }}
      height={gridHeight(rows.length + 1, 48)} rowHeight={48}
      emptyMessage="Nothing needs attention: no scored company is past cadence, and none has an open signal or a live deal."
    />
  );
}

// ---------------------------------------------------------------------------
// Team: who covers whom, and each person's load
// ---------------------------------------------------------------------------

interface MatrixRow { id: string; row: CompanyRow; cells: Map<string, { days: number | null; touches90: number }> }

export function TeamTab({ ctx, filters, onSelect, onFilter }: Pick<Props, 'ctx' | 'filters' | 'onSelect' | 'onFilter'>) {
  const host = useSurfaceHost();
  const rows = useMemo(() => ctx.filtered(filters).filter((r) => !r.reference), [ctx, filters]);
  const m = useMemo(() => coverMatrix(ctx, rows), [ctx, rows]);
  const { load, unowned } = useMemo(() => teamLoad(ctx, rows, filters), [ctx, rows, filters]);
  const matrix: MatrixRow[] = m.rows.filter((x) => x.cells.size || x.row.owner).map((x) => ({ id: x.row.company.id, ...x }));
  const columns = useMemo<SurfaceGridColumn<MatrixRow>[]>(() => [
    { id: 'company', header: 'Company', value: (r) => r.row.company.name, minWidth: 220, flex: 2, cell: (r) => <button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${r.id}`)}>{r.row.company.name}</button> },
    ...m.team.map((t): SurfaceGridColumn<MatrixRow> => ({
      id: `t-${t.key}`, header: t.initials, kind: 'number', minWidth: 76, value: (r) => r.cells.get(t.key)?.days ?? null,
      cell: (r) => {
        const cell = r.cells.get(t.key);
        const owner = r.row.owner?.key === t.key;
        return (
          <Derived name={`${t.name} on ${r.row.company.name}`} how={() => listHow(ctx, `${t.name} with ${r.row.company.name}`, cell?.days == null ? 'never' : `${cell.days} days`, `Touches with the company credited to ${t.name} (set on the touch, else who saved it, else their address on it). Days since the latest to the As Of date.${owner ? ' They own the company.' : ''}`, ctx.companyActivity(r.id).filter((i) => ctx.ourPerson(i)?.key === t.key))}>
            <span className="x-cell">{owner && <span className="x-dot" title="Owner" />}{cell?.days == null ? '—' : `${cell.days}d`}</span>
          </Derived>
        );
      },
    })),
    { id: 'people', header: 'People touched', kind: 'number', minWidth: 130, value: (r) => r.row.touched.touched, cell: (r) => <Derived name="People touched" how={() => peopleHow(ctx, r.row)}>{`${r.row.touched.touched} of ${r.row.touched.of}`}</Derived> },
  ], [ctx, m.team, onSelect]);
  type L = (typeof load)[number] & { id: string };
  const loadRows: L[] = load.map((l) => ({ ...l, id: l.who.key }));
  const loadCols = useMemo<SurfaceGridColumn<L>[]>(() => [
    { id: 'who', header: 'Person', value: (r) => r.who.name, minWidth: 180, flex: 2, cell: (r) => <button type="button" className="x-linkbtn" onClick={() => onFilter({ owner: r.who.key })}>{r.who.name}</button> },
    { id: 'owned', header: 'Accounts owned', kind: 'number', value: (r) => r.owned.length, minWidth: 140, cell: (r) => <Derived name="Accounts owned" how={() => companiesHow(ctx, `${r.who.name}: accounts owned`, 'Companies whose Coverage Owner is this person.', r.owned)}>{fmtCount(r.owned.length)}</Derived> },
    { id: 'past', header: 'Of them past cadence', kind: 'number', value: (r) => r.pastOwned, minWidth: 160, cell: (r) => <Derived name="Owned past cadence" how={() => companiesHow(ctx, `${r.who.name}: owned past cadence`, 'Companies they own that are past cadence.', r.owned.filter((x) => x.cadence.pastCadence))}><span className={r.pastOwned ? 'x-dn' : undefined}>{fmtCount(r.pastOwned)}</span></Derived> },
    { id: 't30', header: 'Touches in 30 days', kind: 'number', value: (r) => r.touches30, minWidth: 150, cell: (r) => <Derived name="Touches in 30 days" how={() => listHow(ctx, `${r.who.name}: touches in 30 days`, fmtCount(r.touches30), 'Touches in the 30 days to the As Of date credited to them.', ctx.within(ctx.activityFor({ kind: 'firm' }, filters).filter((i) => i.kind !== 'TASK' && ctx.ourPerson(i)?.key === r.who.key), 30))}>{fmtCount(r.touches30)}</Derived> },
  ], [ctx, filters, onFilter]);
  return (
    <>
      <Section title="Who covers whom" aside="Days since each of our people last touched each company; the dot marks the owner">
        <host.Grid<MatrixRow> rows={matrix} columns={columns} rowId={(r) => r.id} search={{ placeholder: 'Find a company', noun: ['company', 'companies'] }} height={gridHeight(matrix.length + 1)} rowHeight={40} emptyMessage="None of our people has touched these companies yet, and none owns one." />
      </Section>
      <Section title="Team load" aside="Touches in 30 days against accounts owned">
        {unowned.length > 0 && (
          <p className="x-callout">
            <Derived name="No owner" how={() => companiesHow(ctx, 'Companies with no owner', 'Companies under a lens, not do not contact, with no Coverage Owner.', unowned)}>{fmtCount(unowned.length)}</Derived> {unowned.length === 1 ? 'company has' : 'companies have'} no owner.{' '}
            <button type="button" className="x-linkbtn" onClick={() => onFilter({ owner: NO_OWNER })}>Show them</button>
          </p>
        )}
        <host.Grid<L> rows={loadRows} columns={loadCols} rowId={(r) => r.id} height={gridHeight(loadRows.length, 40, 360)} rowHeight={40} emptyMessage="Nobody owns a company or touched one in the last 30 days." />
      </Section>
    </>
  );
}

/** A company's coverage owner, bound to its value. */
export const ownerBind = (r: CompanyRow) => bind(r.company.id, 'COMPANY', 'COMPANY_COVERAGE_OWNER', 'Coverage Owner', r.company.name);
export { Bound };
