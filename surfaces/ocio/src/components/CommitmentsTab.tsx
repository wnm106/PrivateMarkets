'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Commitment, Fund, Lens, OcioData } from '../lib/types';
import { fmtDate, fmtUsd, parseDay } from '../lib/format';
import { KEY_SEP } from '../lib/tree';
import type { RuleResult } from '../lib/compliance';
import { attestBind, commitmentBind, dealBind, planBind, securityBind, type SECURITY_FIELDS } from '../lib/binds';
import { ATTEST, PLAN, PLAN_LABEL, type AttestKey } from '../lib/data';
import { bookState, type BookState } from '../lib/trades';
import { attestState } from '../lib/eligibility';
import type { CommitmentLine } from '../lib/pipeline';
import { AttestSelect } from './Attest';
import { commitmentRows } from '../lib/how';
import { Bound, BoundIf, Derived, Empty, useInspect } from './common';

type Show = 'all' | 'pending' | 'booked';

/** A trade the books have not taken after this many days is flagged. */
const UNCONFIRMED_DAYS = 5;

type GroupKey = 'none' | 'year' | 'cat' | 'ac' | 'st' | 'sub' | 'rg' | 'ty' | 'det' | 'investmentType' | 'manager' | 'market' | 'country' | 'sector' | 'currency' | 'relationship';
const GROUPS: Array<[GroupKey, string]> = [
  ['none', 'No grouping'], ['year', 'Investment year'], ['cat', 'Category'], ['ac', 'Asset Class'], ['st', 'Strategy'], ['sub', 'Sub-Strategy'],
  ['rg', 'Region'], ['ty', 'Structure Type'], ['det', 'Structure Detail'], ['investmentType', 'Investment Type'], ['manager', 'Manager / GP Firm'],
  ['market', 'Market Classification'], ['country', 'Single-Country Focus'], ['sector', 'Primary Industry Sector'], ['currency', 'Commitment Currency'], ['relationship', 'Relationship'],
];

const TAG_COLS: Array<[keyof Commitment['tags'], string, Lens]> = [
  ['cat', 'Category', 'strategy'], ['ac', 'Asset Class', 'strategy'], ['st', 'Strategy', 'strategy'], ['sub', 'Sub-Strategy', 'strategy'],
  ['rg', 'Region', 'region'], ['ty', 'Structure Type', 'structure'], ['det', 'Detail', 'structure'],
];

/** Which rules flag a commitment: a group that is its asset, manager, sector or year, out of tolerance. */
export function flagsFor(c: Commitment, rules: RuleResult[]): Array<{ rule: string; status: string }> {
  const keys = new Set([c.asset, c.manager, c.sector, c.allocationYear].filter(Boolean) as string[]);
  const out: Array<{ rule: string; status: string }> = [];
  for (const r of rules) {
    if (r.status === 'pass' || r.status === 'na') continue;
    const hit = r.groups.some((g) => g.status !== 'pass' && g.status !== 'na' && keys.has(g.label));
    if (hit) out.push({ rule: r.ruleName, status: r.status });
  }
  return out;
}

const yesNo = (v: boolean | null) => (v == null ? '—' : v ? 'Yes' : 'No');

export function CommitmentsTab({ fund, list: booked, pending, data, rules, editable, onJump, onAttest, onOpenDeal }: {
  fund: Fund;
  list: Commitment[];
  /** Funding plans not yet funded: commitments that are pending. */
  pending: CommitmentLine[];
  data: OcioData;
  rules: RuleResult[] | null;
  editable: boolean;
  onJump: (lens: Lens, key: string) => void;
  onAttest: (line: CommitmentLine, key: AttestKey, value: string) => void;
  onOpenDeal: (dealId: string) => void;
}) {
  const host = useSurfaceHost();
  const inspect = useInspect();
  const [year, setYear] = useState('all');
  const [group, setGroup] = useState<GroupKey>('year');
  const [detail, setDetail] = useState<string | null>(null);
  const [showing, setShowing] = useState<Show>('all');
  const list: CommitmentLine[] = useMemo(() => [
    ...(showing === 'booked' ? [] : pending),
    ...(showing === 'pending' ? [] : booked.map((c) => ({ ...c, pending: null }))),
  ], [booked, pending, showing]);
  const label = (code: string | null) => (code ? data.taxonomy.labels[code] || code : null);
  const sleeveName = (id: string) => data.funds.find((f) => f.id === id)?.name || '';
  const years = useMemo(() => [...new Set(list.map((c) => c.date.slice(0, 4)))].sort().reverse(), [list]);
  const shown = list.filter((c) => year === 'all' || c.date.startsWith(year));
  const total = shown.reduce((s, c) => s + c.amount, 0);
  const groupValue = (c: CommitmentLine): string => {
    if (group === 'year') return c.date.slice(0, 4);
    if (group in c.tags) return label(c.tags[group as keyof Commitment['tags']]) || 'Not classified';
    return String((c as unknown as Record<string, unknown>)[group] ?? 'Not recorded');
  };
  const groups = ((): Array<[string, CommitmentLine[]]> => {
    if (group === 'none') return [['', shown]];
    const m = new Map<string, CommitmentLine[]>();
    shown.forEach((c) => { const g = groupValue(c); m.set(g, [...(m.get(g) || []), c]); });
    return [...m.entries()].sort((a, b) => (group === 'year' ? b[0].localeCompare(a[0]) : b[1].reduce((s, c) => s + c.amount, 0) - a[1].reduce((s, c) => s + c.amount, 0)));
  })();

  if (!booked.length && !pending.length) return <Empty>No commitments, pending or booked, for {fund.name} yet.</Empty>;
  const open = detail ? list.find((c) => c.id === detail) : null;
  const pathKey = (c: Commitment, col: keyof Commitment['tags'], lens: Lens) => {
    const seq = lens === 'strategy' ? ['cat', 'ac', 'st', 'sub'] : lens === 'region' ? ['rg', 'ac'] : ['cat', 'ty', 'det'];
    const upto = seq.slice(0, seq.indexOf(col) + 1) as Array<keyof Commitment['tags']>;
    return upto.map((k) => c.tags[k]).join(KEY_SEP);
  };
  const sec = (c: Commitment, field: keyof typeof SECURITY_FIELDS, text: string | null) => <Bound {...securityBind(c, field)} value={text || undefined}>{text || '—'}</Bound>;
  const pos = (c: Commitment, field: keyof typeof commitmentBind, text: string | null) => <Bound {...commitmentBind[field](c)} value={text || undefined}>{text || '—'}</Bound>;
  // A pending line's amount is on its plan and its date is the deal's target close.
  // A trade's amount and date are on its plan; the position's own amount is on the position.
  const planOf = (c: CommitmentLine) => c.pending?.plan ?? c.trade;
  const amountOf = (c: CommitmentLine) => {
    const p = planOf(c);
    if (p) return <BoundIf bind={planBind.amount(p)} value={fmtUsd(c.amount)}>{fmtUsd(c.amount) || '$0'}</BoundIf>;
    if (c.amount !== data.holdings.find((h) => h.id === c.holdingId)?.amount) {
      return <Derived name={`${c.name} amount before its trades`} how={() => ({ title: `${c.name}: the position’s own amount`, value: fmtUsd(c.amount), formula: 'The position’s amount less the trades committed on it here.', rows: [{ label: 'Position amount', value: fmtUsd(data.holdings.find((h) => h.id === c.holdingId)?.amount) || '$0', bind: commitmentBind.amount({ ...c, id: c.holdingId }) }, ...booked.filter((x) => x.holdingId === c.holdingId && x.trade).map((x) => ({ label: `${x.trade!.direction || 'Trade'} ${x.date}`, value: fmtUsd(x.amount) || '$0', bind: planBind.amount(x.trade!) }))] })}>{fmtUsd(c.amount)}</Derived>;
    }
    return pos({ ...c, id: c.holdingId }, 'amount', fmtUsd(c.amount));
  };
  const dateOf = (c: CommitmentLine) => {
    if (c.pending) return c.date ? <Bound {...dealBind.close(c.pending.deal)} value={c.date}>{fmtDate(parseDay(c.date)!)}</Bound> : '—';
    if (c.trade) return <Bound {...planBind.tradeDate(c.trade)} value={c.date}>{c.date}</Bound>;
    return pos({ ...c, id: c.holdingId }, 'date', c.date);
  };
  const attestOf = (c: CommitmentLine, key: AttestKey) => (
    <AttestSelect k={key} value={c[key]} bind={planOf(c) ? attestBind.plan(planOf(c)!, key) : attestBind.position({ ...c, id: c.holdingId }, key)} editable={editable} label={`${sleeveName(c.sleeveId)}, ${c.name}`} onChange={(v) => onAttest(c, key, v)} />
  );
  // Whether the books have taken each traded line: read from the sources on its position.
  const [books, setBooks] = useState<Record<string, BookState>>({});
  const traded = useMemo(() => booked.filter((c) => c.trade?.status === PLAN.traded), [booked]);
  useEffect(() => {
    let gone = false;
    void Promise.all(traded.map(async (c) => [c.trade!.id, await bookState(host, c.trade!)] as const)).then((rows) => {
      if (!gone) setBooks(Object.fromEntries(rows.filter(([, b]) => !b.error)));
    });
    return () => { gone = true; };
    // Read again when the traded lines change; the host is stable.
  }, [traded.map((c) => c.trade!.id).join(',')]);
  const asOfDay = host.asOfDate;
  /** What a line in the book is: the position's own amount, or a trade on it and how far the books have taken it. */
  const bookLabel = (c: CommitmentLine): { text: string; tone: string; how: string } => {
    if (!c.trade) return { text: 'In the book', tone: 'ok', how: 'The position’s own amount beyond its trades: an older commitment, or the accounting system’s adjustment.' };
    if (c.trade.status === PLAN.booked) return { text: 'Booked', tone: 'ok', how: 'Committed here and taken by the books.' };
    const b = books[c.trade.id];
    if (b?.state === 'break') return { text: 'Break', tone: 'breach', how: `The books (${b.source}) hold ${fmtUsd(b.theirs)} on the position; the trades here make ${fmtUsd(b.ours)}.` };
    if (b?.state === 'booked') return { text: 'Booked', tone: 'ok', how: `The books (${b.source}) hold the same amount on the position.` };
    const age = c.trade.tradeDate ? (Date.parse(asOfDay) - Date.parse(c.trade.tradeDate)) / 864e5 : 0;
    if (age > UNCONFIRMED_DAYS) return { text: 'Unconfirmed', tone: 'near', how: `Traded ${Math.round(age)} days ago and the books have not taken it.` };
    return { text: 'Traded', tone: 'pend', how: b ? 'Committed here; the books have not taken it yet.' : 'Committed here. Checking whether the books have taken it…' };
  };
  const statusOf = (c: CommitmentLine) => {
    if (c.pending) return <Bound {...planBind.status(c.pending.plan)} value={c.pending.plan.status || PLAN.draft}><span className="da-st near">Pending · {PLAN_LABEL[c.pending.plan.status || PLAN.draft]}</span></Bound>;
    const l = bookLabel(c);
    return (
      <Derived name={`${c.name} status`} how={() => ({ title: `${c.name}: ${l.text}`, value: l.text, formula: l.how, rows: c.trade ? [{ label: 'Funding status', value: PLAN_LABEL[c.trade.status || ''] || c.trade.status || '', bind: planBind.status(c.trade) }, { label: 'Trade direction', value: c.trade.direction || '', bind: planBind.direction(c.trade) }, { label: 'Position amount', value: fmtUsd(data.holdings.find((h) => h.id === c.holdingId)?.amount) || '$0', bind: commitmentBind.amount({ ...c, id: c.holdingId }) }] : [] })}>
        <span className={`da-st ${l.tone}`}>{l.text}</span>{c.trade?.direction && c.trade.direction !== 'Buy' ? <small> {c.trade.direction}</small> : null}
      </Derived>
    );
  };
  const pendingTotal = pending.reduce((s, c) => s + c.amount, 0);
  const openAttest = pending.filter((c) => ATTEST.some((a) => attestState(a.key, c[a.key]) !== 'ok')).length;
  const groupLabel = GROUPS.find(([k]) => k === group)?.[1];

  const card: Array<[string, ReactNode]> = open ? [
    ['Status', statusOf(open)],
    [open.pending ? 'Proposed commitment' : 'Commitment', amountOf(open)],
    [open.pending ? 'Target close' : 'Commit date', dateOf(open)],
    ...(open.pending || open.trade ? [] : [['Allocation tranche', pos({ ...open, id: open.holdingId }, 'allocationYear', open.allocationYear)], ['Currency', pos({ ...open, id: open.holdingId }, 'currency', open.currency)]] as Array<[string, ReactNode]>),
    ['Investment type', sec(open, 'investmentType', open.investmentType)],
    ['Underlying asset', sec(open, 'asset', open.asset)],
    ['Manager', sec(open, 'manager', open.manager)],
    ['Market', sec(open, 'market', open.market)],
    ['Country focus', sec(open, 'country', open.country)],
    ['Sector', sec(open, 'sector', open.sector)],
    ['Underlying fund size', sec(open, 'fundSize', open.fundSize != null ? fmtUsd(open.fundSize) : null)],
    ['Share of underlying fund', open.fundSize
      ? <Derived name="Share of underlying fund" how={() => ({ title: `${open.name}: share of underlying fund`, value: `${((open.amount / open.fundSize!) * 100).toFixed(2)}%`, formula: 'The original commitment divided by the size of the fund it was made to.', rows: [{ label: 'Original commitment', value: fmtUsd(open.amount), bind: commitmentBind.amount(open) }, { label: 'Underlying fund size', value: fmtUsd(open.fundSize), bind: securityBind(open, 'fundSize') }] })}>{((open.amount / open.fundSize) * 100).toFixed(2)}%</Derived>
      : '—'],
    ['First-time fund', sec(open, 'firstTime', yesNo(open.firstTime))],
    ['Relationship', sec(open, 'relationship', open.relationship)],
    ...ATTEST.map((a): [string, ReactNode] => [a.label, attestOf(open, a.key)]),
  ] : [];

  return (
    <section className="da-sec">
      <div className="da-toolbar">
        <label htmlFor="ocioYear">Year</label>
        <div className="cr-seg" role="group" aria-label="Which commitments">
          {([['all', 'All'], ['pending', `Pending (${pending.length})`], ['booked', `Booked (${booked.length})`]] as Array<[Show, string]>).map(([k, l]) => (
            <button key={k} className={showing === k ? 'on' : ''} aria-pressed={showing === k} onClick={() => { setShowing(k); setDetail(null); }}>{l}</button>
          ))}
        </div>
        <select className="x-sel" id="ocioYear" value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="all">All years</option>
          {years.map((y) => <option key={y}>{y}</option>)}
        </select>
        <label htmlFor="ocioGroup">Group by</label>
        <select className="x-sel" id="ocioGroup" value={group} onChange={(e) => setGroup(e.target.value as GroupKey)}>
          {GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <span className="x-hint">
          {shown.length} shown · {fmtUsd(total) || '$0'}
          {pending.length > 0 && <> · <Derived name="Pending commitments" how={() => ({ title: `${fund.name}: pending commitments`, value: fmtUsd(pendingTotal) || '$0', formula: 'Draft and approved funding plans not yet funded, added up. Each is a proposed commitment of one sleeve to one deal.', rows: pending.slice(0, 12).map((c) => ({ label: `${c.name} · ${sleeveName(c.sleeveId)}`, sub: c.pending!.plan.status || 'DRAFT', value: fmtUsd(c.amount) || '$0', bind: planBind.amount(c.pending!.plan) })), more: pending.length > 12 ? pending.length - 12 : undefined })}>{fmtUsd(pendingTotal) || '$0'} pending</Derived>{openAttest > 0 && <>, <span className="fs-warn">{openAttest} with an attestation open</span></>}</>}
          {' '}· select a row for its detail, a tag to open that target level, or right-click a value for its sources
        </span>
      </div>
      {open && (
        <div className="x-detail">
          <div className="da-phrow">
            <div>
              <small>{sleeveName(open.sleeveId)}{open.pending ? ' · pending' : ''}</small>
              <h3>{open.pending ? open.name : <a href={host.href(`/positions/${open.holdingId}`)}>{open.name}</a>}</h3>
            </div>
            <span>
              {open.pending || open.trade
                ? <button className="btn btn-sm" onClick={() => onOpenDeal((open.pending?.deal.id ?? open.trade!.dealId))}>Open the allocation</button>
                : null}{' '}
              {!open.pending && <a className="btn btn-sm" href={host.href(`/positions/${open.holdingId}`)}>Open the position</a>}{' '}
              <button className="btn btn-sm" onClick={() => setDetail(null)}>Close</button>
            </span>
          </div>
          <dl className="x-dl">
            {card.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        </div>
      )}
      <div className="da-gridwrap x-gridwrap">
        <table className="da-grid x-hgrid">
          <thead>
            <tr>
              <th>Commitment</th>
              {fund.kind === 'client' && <th>Sleeve</th>}
              <th>Status</th>
              <th className="num">Date</th>
              <th className="num">Commitment</th>
              {ATTEST.map((a) => <th key={a.key} title={a.label}>{a.short}</th>)}
              {TAG_COLS.map(([, l]) => <th key={l}>{l}</th>)}
              <th title="Rules on the mandate that flag this commitment">Compliance</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(([g, rows]) => {
              const sum = rows.reduce((s, c) => s + c.amount, 0);
              return [
                g ? (
                  <tr key={`g-${g}`} className="x-grouprow">
                    <td colSpan={TAG_COLS.length + 5 + ATTEST.length + (fund.kind === 'client' ? 1 : 0)}>
                      {groupLabel}: {g}
                      <small>
                        {' '}{rows.length} commitments ·{' '}
                        <Derived name={`${groupLabel} ${g} committed`} how={() => ({ title: `${groupLabel}: ${g}`, value: fmtUsd(sum), formula: `Original commitments in this group, added up. ${total ? Math.round((sum / total) * 100) : 0}% of the ${fmtUsd(total)} shown.`, ...commitmentRows(rows) })}>{fmtUsd(sum)}</Derived>
                        {' '}· {total ? Math.round((sum / total) * 100) : 0}% of shown
                      </small>
                    </td>
                  </tr>
                ) : null,
                ...rows.map((c) => {
                  const flags = rules && !c.pending && !c.trade ? flagsFor(c, rules) : [];
                  return (
                    <tr key={c.id} tabIndex={0} className={detail === c.id ? 'sel x-rowlink' : 'x-rowlink'} onClick={() => setDetail(c.id)} onKeyDown={(e) => { if (e.key === 'Enter') setDetail(c.id); }}>
                      <td><b>{c.pending ? c.name : <a href={host.href(`/positions/${c.holdingId}`)} title="Open the position" onClick={(e) => e.stopPropagation()}>{c.name}</a>}</b><small>{sec(c, 'manager', c.manager)}</small></td>
                      {fund.kind === 'client' && <td>{sleeveName(c.sleeveId)}</td>}
                      <td className="x-nw">{statusOf(c)}</td>
                      <td className="num">{dateOf(c)}</td>
                      <td className="num">{amountOf(c)}</td>
                      {ATTEST.map((a) => <td key={a.key} onClick={(e) => e.stopPropagation()}>{attestOf(c, a.key)}</td>)}
                      {TAG_COLS.map(([col, colLabel, lens]) => (
                        <td key={col}>
                          {c.tags[col]
                            ? (
                              <button
                                className="x-tag attr-inspectable"
                                data-attr={securityBind(c, col).code}
                                title={`${colLabel}: select to open this target level, right-click for sources`}
                                onClick={(e) => { e.stopPropagation(); onJump(lens, pathKey(c, col, lens)); }}
                                onContextMenu={inspect(securityBind(c, col), label(c.tags[col]) || undefined)}
                              >
                                {label(c.tags[col])}
                              </button>
                            )
                            : <span className="x-tag na">n/a</span>}
                        </td>
                      ))}
                      <td>
                        {flags.length
                          ? (
                            <Derived name={`${c.name} compliance flags`} how={() => ({ title: `${c.name}: rules that flag it`, value: `${flags.length} flag${flags.length === 1 ? '' : 's'}`, formula: 'Rules on this mandate where the compliance engine scored a group out of tolerance, and that group is this commitment’s asset, manager, sector or allocation year.', rows: flags.map((f) => ({ label: f.rule, value: f.status })) })}>
                              <span className={`da-st ${flags.some((f) => f.status === 'breach') ? 'breach' : 'near'}`}>{flags.length} flag{flags.length === 1 ? '' : 's'}</span>
                            </Derived>
                          )
                          : <span className="x-nil">·</span>}
                      </td>
                    </tr>
                  );
                }),
              ];
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={fund.kind === 'client' ? 4 : 3}>Total shown</td>
              <td className="num"><b><Derived name="Total committed, shown" how={() => ({ title: 'Total shown', value: fmtUsd(total), formula: `Commitments in the list${showing === 'all' ? ', pending and booked' : showing === 'pending' ? ', pending only' : ', booked only'}${year === 'all' ? '' : `, for ${year}`}, added up.`, ...commitmentRows(shown) })}>{fmtUsd(total)}</Derived></b></td>
              <td colSpan={TAG_COLS.length + 1 + ATTEST.length}>{shown.length} commitments</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
