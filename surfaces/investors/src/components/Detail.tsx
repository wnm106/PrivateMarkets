'use client';

import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { ChartFrame, labelStride } from '@tapestrai/ui';
import type { ProfileLists } from '../lib/data';
import { count, day, exact, money, multiple, parseDate, parseMoney, parsePercent, pct } from '../lib/format';
import {
  capitalBind, capitalHow, commitmentBind, countHow, fundBind, irrHow, lookBarHow, lookFundHow, lookRowHow, lookTotalHow, pctOfAumHow,
  industryBind, pooledIrrHow, positionBind, profileBind, quarterHow, ratioHow, rollHow, shareHow, sourceHow, statementBind, sumHow, totalRatioHow,
  PROFILE_ATTR, type CapitalField,
} from '../lib/how';
import type { DocumentRow, Group, Holding, Investor, LookBar, Statement, TabKey } from '../lib/types';
import { Bound, Derived, Editable, Empty, Figure, ShareBar } from './common';

/** One profile value changed in place: which attribute, the value to store, and how it reads. */
export interface ProfileEdit { key: keyof typeof PROFILE_ATTR; value: string; label: string }

// ---------- ribbon ----------

export function Ribbon({ investor, owner, lists, editable, onEdit, kycFacts }: {
  investor: Investor;
  /** The KYC standing, risk and next review, read-only, for someone who may read KYC. Replaces the hand-kept KYC status. */
  kycFacts?: ReactNode;
  owner: string | null;
  lists: ProfileLists | null;
  editable: boolean;
  onEdit: (edit: ProfileEdit) => void;
}) {
  const host = useSurfaceHost();
  const p = investor.profile;
  const t = investor.totals;
  const all = investor.holdings;
  const edit = (key: ProfileEdit['key']) => (value: string, label: string) => onEdit({ key, value, label });
  const inList = (options: Array<{ code: string }> | undefined) => (text: string) => (options?.some((option) => option.code === text) ? text : null);
  const scope = 'all investments';
  const estimated = t.estimatedInvestments > 0;
  return (
    <header className="da-ribbon x-ribbon">
      <div className="da-title x-title">
        <div>
          <span className="da-chip">Investor</span>
          <h1><a href={host.href(`/investors/${p.id}`)} title="Open the record">{p.name}</a></h1>
        </div>
        <span className="x-chips">
          {investor.byStrategy.filter((group) => group.code !== 'NONE').map((group) => (
            <Derived key={group.code} name={`${group.label} share`} how={() => ({ title: `${group.label}`, value: money(group.commitment), formula: `Commitment to funds whose strategy is ${group.label}: ${pct(group.sharePct)} of the investor's commitment.`, rows: all.filter((holding) => holding.strategyCode === group.code).map((holding) => ({ label: holding.fundName, value: money(holding.commitment), bind: commitmentBind(holding) })) })}>
              <span className="x-strat">{group.label} {pct(group.sharePct, 0)}</span>
            </Derived>
          ))}
        </span>
      </div>
      <dl className="x-profile" aria-label="Investor profile">
        <div><dt>Type</dt><dd><Editable bind={profileBind(p, 'type')} shown={p.typeLabel || ''} raw={p.typeCode || ''} editable={editable && !!lists} kind="list" options={lists?.type} parse={inList(lists?.type)} onCommit={edit('type')} /></dd></div>
        <div><dt>Domicile</dt><dd><Editable bind={profileBind(p, 'domicile')} shown={p.domicileLabel || ''} raw={p.domicileCode || ''} editable={editable && !!lists} kind="list" options={lists?.country} parse={inList(lists?.country)} onCommit={edit('domicile')} /></dd></div>
        <div><dt>Tax status</dt><dd><Editable bind={profileBind(p, 'tax')} shown={p.taxStatusLabel || ''} raw={p.taxStatusCode || ''} editable={editable && !!lists} kind="list" options={lists?.tax} parse={inList(lists?.tax)} onCommit={edit('tax')} /></dd></div>
        <div>
          <dt>Assets</dt>
          <dd>
            <Editable bind={profileBind(p, 'aum')} shown={p.aum == null ? '' : money(p.aum)} raw={p.aum == null ? '' : money(p.aum).replace('$', '')} editable={editable} kind="money" placeholder="e.g. 4.2B" parse={(text) => { const v = parseMoney(text); return v == null ? null : String(v); }} onCommit={edit('aum')} />
            {p.commitmentPctOfAum != null && <small><Derived name="Commitment as a share of assets" how={() => pctOfAumHow(investor)}>{pct(p.commitmentPctOfAum, 2)}</Derived> committed here</small>}
          </dd>
        </div>
        <div><dt>Private markets target</dt><dd><Editable bind={profileBind(p, 'pmTarget')} shown={p.pmTargetPct == null ? '' : pct(p.pmTargetPct)} raw={p.pmTargetPct == null ? '' : String(p.pmTargetPct)} editable={editable} kind="percent" placeholder="e.g. 15" parse={(text) => { const v = parsePercent(text); return v == null ? null : String(v); }} onCommit={edit('pmTarget')} /></dd></div>
        <div><dt>Investor since</dt><dd><Editable bind={profileBind(p, 'since')} shown={day(p.since)} raw={p.since || ''} editable={editable} kind="date" parse={parseDate} onCommit={edit('since')} /></dd></div>
        {/* KYC status is never typed in: only an approved case or an administrator's report writes it. */}
        {kycFacts || <div><dt>KYC</dt><dd><Bound {...profileBind(p, 'kyc')} value={p.kycStatusLabel || ''}>{p.kycStatusLabel || <span className="x-nil">No KYC status</span>}</Bound></dd></div>}
        <div><dt>Consultant</dt><dd><Editable bind={profileBind(p, 'consultant')} shown={p.consultant || ''} raw={p.consultant || ''} editable={editable} kind="text" placeholder="Firm name" parse={(text) => text.trim() || null} onCommit={edit('consultant')} /></dd></div>
        <div><dt>Covered by</dt><dd>{owner || <a href={host.href(`/investors/${p.id}`)}>Assign on the record</a>}</dd></div>
      </dl>
      <div className="da-facts x-facts" role="group" aria-label="Capital and returns">
        <div className="da-fact">
          <span>Commitment</span>
          <strong><Derived name="Commitment" how={() => sumHow(all, 'commitment', t.commitment, scope)}>{money(t.commitment)}</Derived></strong>
          <small>
            <Derived name="Investments" how={() => countHow('Investments', String(t.investments), 'Commitments of this investor to a fund vehicle, in force at the As Of date.', all)}>{count(t.investments)}</Derived> investments in{' '}
            <Derived name="Funds" how={() => countHow('Funds', String(t.funds), 'Fund programs the investor is in. Vehicles of one program (its main fund, a feeder, a co-invest vehicle) count once.', all)}>{count(t.funds)}</Derived> funds
          </small>
        </div>
        <div className="da-fact">
          <span>Called</span>
          <strong><Derived name="Called" how={() => sumHow(all, 'called', t.called, scope)} className={estimated ? 'x-est' : ''}>{money(t.called)}</Derived></strong>
          <small><Derived name="Share called" how={() => totalRatioHow('calledPct', t, pct(t.calledPct), scope)}>{pct(t.calledPct)}</Derived> of commitment</small>
        </div>
        <div className="da-fact">
          <span>Unfunded</span>
          <strong><Derived name="Unfunded" how={() => sumHow(all, 'unfunded', t.unfunded, scope)} className={estimated ? 'x-est' : ''}>{money(t.unfunded)}</Derived></strong>
          <small>still to be called</small>
        </div>
        <div className="da-fact">
          <span>Distributed</span>
          <strong><Derived name="Distributed" how={() => sumHow(all, 'distributed', t.distributed, scope)} className={estimated ? 'x-est' : ''}>{money(t.distributed)}</Derived></strong>
          <small><Derived name="DPI" how={() => totalRatioHow('dpi', t, multiple(t.dpi), scope)}>{multiple(t.dpi)}</Derived> DPI</small>
        </div>
        <div className="da-fact">
          <span>NAV</span>
          <strong><Derived name="NAV" how={() => sumHow(all, 'nav', t.nav, scope)} className={estimated ? 'x-est' : ''}>{money(t.nav)}</Derived></strong>
          <small>{t.lastStatementDate ? `statements to ${day(t.lastStatementDate)}` : 'no statement on file'}</small>
        </div>
        <div className="da-fact">
          <span>TVPI</span>
          <strong className={t.tvpi != null && t.tvpi < 1 ? 'dn' : ''}><Derived name="TVPI" how={() => totalRatioHow('tvpi', t, multiple(t.tvpi), scope)}>{multiple(t.tvpi)}</Derived></strong>
          <small><Derived name="Gain" how={() => totalRatioHow('gain', t, money(t.gain), scope)}>{money(t.gain)}</Derived> gain</small>
        </div>
        <div className="da-fact">
          <span>Net IRR</span>
          <strong><Derived name="Net IRR" how={() => pooledIrrHow(investor)}>{t.netIrr == null ? '—' : pct(t.netIrr)}</Derived></strong>
          <small>{t.netIrr == null ? t.irrNote || 'no rate' : 'pooled across funds'}</small>
        </div>
      </div>
      {estimated && (
        <p className="x-ribbon-note">
          <i className="x-estmark" /> {t.estimatedInvestments} of {t.investments} investments ({pct(t.estimatedPct, 0)} of commitment) {t.estimatedInvestments === 1 ? 'has' : 'have'} no capital account statement on file. Figures in italics include an estimate: the commitment share of the fund.
        </p>
      )}
    </header>
  );
}

// ---------- investments ----------

type GroupBy = 'strategy' | 'role' | 'none';

function capitalCell(holding: Holding, field: CapitalField) {
  return (
    <Figure
      bind={capitalBind(holding, field)}
      how={() => capitalHow(holding, field)}
      name={field}
      value={money(holding[field])}
      className={holding.source === 'ESTIMATE' ? 'x-est' : ''}
    />
  );
}

export function InvestmentsTab({ investor }: { investor: Investor }) {
  const host = useSurfaceHost();
  const [by, setBy] = useState<GroupBy>('strategy');
  const groups: Array<{ group: Group | null; rows: Holding[] }> = by === 'none'
    ? [{ group: null, rows: investor.holdings }]
    : (by === 'strategy' ? investor.byStrategy : investor.byRole).map((group) => ({
      group,
      rows: investor.holdings.filter((holding) => ((by === 'strategy' ? holding.strategyCode : holding.roleCode) || 'NONE') === group.code),
    }));
  const t = investor.totals;
  if (!investor.holdings.length) return <Empty>No commitments are recorded for this investor at the As Of date. A commitment links an investor to a fund; add one from the investor's record.</Empty>;
  return (
    <section>
      <div className="da-sechead x-sechead">
        <div><h2>Investments</h2><p>Each commitment to a fund vehicle, with what has been called, returned and what it is worth.</p></div>
        <div className="cr-seg" role="group" aria-label="Group by">
          {(['strategy', 'role', 'none'] as GroupBy[]).map((option) => (
            <button key={option} className={by === option ? 'on' : ''} aria-pressed={by === option} onClick={() => setBy(option)}>{option === 'strategy' ? 'By strategy' : option === 'role' ? 'By vehicle' : 'No groups'}</button>
          ))}
        </div>
      </div>
      <div className="da-gridwrap x-gridwrap">
        <table className="da-grid x-invest">
          <thead>
            <tr>
              <th>Fund</th><th>Vehicle</th><th>Vintage</th>
              <th className="num">Commitment</th><th className="num">Called</th><th className="num">Unfunded</th><th className="num">Distributed</th>
              <th className="num">NAV</th><th className="num">DPI</th><th className="num">TVPI</th><th className="num">Net IRR</th><th>Figures from</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(({ group, rows }) => (
              <Fragment key={group?.code || 'all'}>
                {group && (
                  <tr className="x-grouprow">
                    <td colSpan={3}>{group.label}<small>{group.investments} investment{group.investments === 1 ? '' : 's'} · <Derived name="Share of commitment" how={() => ({ title: `${group.label} share of commitment`, value: pct(group.sharePct), formula: 'This group\'s commitment over the investor\'s total commitment.', rows: [{ label: group.label, value: money(group.commitment) }, { label: 'All investments', value: money(t.commitment) }] })}>{pct(group.sharePct)}</Derived> of commitment</small></td>
                    {(['commitment', 'called', 'unfunded', 'distributed', 'nav'] as const).map((field) => (
                      <td key={field} className="num"><Derived name={field} how={() => sumHow(rows, field, group[field], group.label)}>{money(group[field])}</Derived></td>
                    ))}
                    <td className="num"><Derived name="DPI" how={() => totalRatioHow('dpi', group, multiple(group.dpi), group.label)}>{multiple(group.dpi)}</Derived></td>
                    <td className="num"><Derived name="TVPI" how={() => totalRatioHow('tvpi', group, multiple(group.tvpi), group.label)}>{multiple(group.tvpi)}</Derived></td>
                    <td colSpan={2} />
                  </tr>
                )}
                {rows.map((holding) => (
                  <tr key={holding.commitmentId}>
                    <td className="x-namecell">
                      <b><a href={host.href(`/funds/${holding.fundId}/overview`)}>{holding.fundName}</a></b>
                      <small>
                        {holding.programName ? `${holding.programName} · ` : ''}
                        {by !== 'strategy' && <><Bound {...fundBind(holding, 'FUND_STRATEGY', 'Strategy')} value={holding.strategyLabel || ''}>{holding.strategyLabel || 'No strategy'}</Bound> · </>}
                        committed <Bound {...commitmentBind(holding, 'COMMITMENT_DATE', 'Commitment Date')} value={day(holding.commitmentDate)}>{day(holding.commitmentDate) || 'date not recorded'}</Bound>
                      </small>
                    </td>
                    <td><Bound {...fundBind(holding, 'FUND_VEHICLE_ROLE', 'Vehicle Role')} value={holding.roleLabel || ''}><span className={`x-tag${holding.roleCode === 'CO_INVEST' ? ' co' : ''}${holding.roleLabel ? '' : ' na'}`}>{holding.roleLabel || 'Not recorded'}</span></Bound></td>
                    <td><Bound {...fundBind(holding, 'FUND_VINTAGE', 'Vintage')} value={holding.vintage || ''}>{holding.vintage || '—'}</Bound></td>
                    <td className="num"><Bound {...commitmentBind(holding)} value={money(holding.commitment)}>{money(holding.commitment)}</Bound></td>
                    <td className="num">{capitalCell(holding, 'called')}</td>
                    <td className="num">{capitalCell(holding, 'unfunded')}</td>
                    <td className="num">{capitalCell(holding, 'distributed')}</td>
                    <td className="num">{capitalCell(holding, 'nav')}</td>
                    <td className="num"><Derived name="DPI" how={() => ratioHow(holding, 'dpi')}>{multiple(holding.dpi)}</Derived></td>
                    <td className="num"><Derived name="TVPI" how={() => ratioHow(holding, 'tvpi')}>{multiple(holding.tvpi)}</Derived></td>
                    <td className="num"><Derived name="Net IRR" how={() => irrHow(holding)}>{holding.netIrr == null ? '—' : pct(holding.netIrr)}</Derived></td>
                    <td>
                      <Derived name="Where the figures come from" how={() => sourceHow(holding)}>
                        <span className={`da-st ${holding.source === 'STATEMENT' ? 'ok' : holding.source === 'ESTIMATE' ? 'near' : 'na'}`}>{holding.source === 'STATEMENT' ? 'Statement' : holding.source === 'ESTIMATE' ? 'Estimated' : 'No figures'}</span>
                      </Derived>
                      <small>{holding.source === 'STATEMENT' ? day(holding.statementDate) : 'No statement on file'}{holding.missingPeriods.length && holding.source === 'STATEMENT' ? ` · ${holding.missingPeriods.length} later not on file` : ''}</small>
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>All investments</td>
              {(['commitment', 'called', 'unfunded', 'distributed', 'nav'] as const).map((field) => (
                <td key={field} className="num"><Derived name={field} how={() => sumHow(investor.holdings, field, t[field], 'all investments')}>{money(t[field])}</Derived></td>
              ))}
              <td className="num"><Derived name="DPI" how={() => totalRatioHow('dpi', t, multiple(t.dpi), 'all investments')}>{multiple(t.dpi)}</Derived></td>
              <td className="num"><Derived name="TVPI" how={() => totalRatioHow('tvpi', t, multiple(t.tvpi), 'all investments')}>{multiple(t.tvpi)}</Derived></td>
              <td className="num"><Derived name="Net IRR" how={() => pooledIrrHow(investor)}>{t.netIrr == null ? '—' : pct(t.netIrr)}</Derived></td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

// ---------- capital ----------

function FlowChart({ investor }: { investor: Investor }) {
  const quarters = investor.quarters;
  const peak = Math.max(1, ...quarters.map((quarter) => Math.max(quarter.contributions, quarter.distributions)));
  // Drawn in pixels at the size it is shown (docs/CHARTS.md): a wider card spaces the quarters out, never the type.
  return (
    <ChartFrame className="x-chart" label="Contributions and distributions by quarter" height={200}>
      {({ width, height }) => {
        const mid = 96;
        const scale = 76 / peak;
        const left = 80;
        const pitch = Math.max(1, (width - left - 8) / Math.max(quarters.length, 1));
        const bar = Math.min(34, pitch * 0.55);
        const stride = labelStride(pitch, 56);
        // A bar's own figure is shown only where the bar is wide enough to carry it.
        const figures = pitch >= 56;
        return (
          <>
            <line className="x-gl" x1="68" x2={width - 8} y1={mid} y2={mid} />
            <text className="x-ax" x="0" y={mid - 60}>Returned</text>
            <text className="x-ax" x="0" y={mid + 66}>Paid in</text>
            {quarters.map((quarter, index) => {
              const x = left + index * pitch + (pitch - bar) / 2;
              const up = quarter.distributions * scale;
              const down = quarter.contributions * scale;
              return (
                <g key={quarter.periodEnd}>
                  {up > 0 && <rect className="x-bar-out" x={x} y={mid - up} width={bar} height={up} rx="2"><title>{`${quarter.label} distributions: ${money(quarter.distributions)}`}</title></rect>}
                  {down > 0 && <rect className={`x-bar-in${quarter.estimated ? ' est' : ''}`} x={x} y={mid} width={bar} height={down} rx="2"><title>{`${quarter.label} contributions: ${money(quarter.contributions)}`}</title></rect>}
                  {figures && up > 0 && <text className="x-lb" x={x + bar / 2} y={mid - up - 4} textAnchor="middle">{money(quarter.distributions)}</text>}
                  {figures && down > 0 && <text className="x-lb" x={x + bar / 2} y={mid + down + 13} textAnchor="middle">{money(quarter.contributions)}</text>}
                  {(quarters.length - 1 - index) % stride === 0 && <text className="x-ax" x={x + bar / 2} y={height - 4} textAnchor="middle">{quarter.label}</text>}
                </g>
              );
            })}
          </>
        );
      }}
    </ChartFrame>
  );
}

export function CapitalTab({ investor }: { investor: Investor }) {
  const quarters = investor.quarters;
  const t = investor.totals;
  if (!quarters.length) return <Empty>No contributions or distributions on or before the As Of date. They come from capital account statements, or from a fund's own calls and distributions where no statement is on file.</Empty>;
  const newest = [...quarters].reverse();
  const paidIn = quarters.reduce((sum, quarter) => sum + quarter.contributions, 0);
  const paidOut = quarters.reduce((sum, quarter) => sum + quarter.distributions, 0);
  return (
    <section>
      <div className="da-sechead x-sechead">
        <div><h2>Capital by quarter</h2><p>What the investor paid in and was paid back each quarter, across all its funds, and where that left it.</p></div>
      </div>
      <div className="x-card"><FlowChart investor={investor} /></div>
      <div className="da-gridwrap x-gridwrap">
        <table className="da-grid x-capital">
          <thead>
            <tr>
              <th>Quarter</th><th className="num">Contributions</th><th className="num">Distributions</th><th className="num">Net cash</th>
              <th className="num">Called to date</th><th className="num">Distributed to date</th><th className="num">NAV on statements</th><th>Statements</th>
            </tr>
          </thead>
          <tbody>
            {newest.map((quarter) => {
              const cell = (field: Parameters<typeof quarterHow>[1], value: number | null, tone = '') => (
                <td className="num"><Derived name={field} how={() => quarterHow(quarter, field, investor.statements)} className={`${quarter.estimated && field !== 'statementNav' ? 'x-est' : ''} ${tone}`.trim()}>{money(value)}</Derived></td>
              );
              return (
                <tr key={quarter.periodEnd}>
                  <td><b>{quarter.label}</b><small>to {day(quarter.periodEnd)}</small></td>
                  {cell('contributions', quarter.contributions)}
                  {cell('distributions', quarter.distributions)}
                  {cell('net', quarter.net, quarter.net < 0 ? 'x-neg' : '')}
                  {cell('cumulativeCalled', quarter.cumulativeCalled)}
                  {cell('cumulativeDistributed', quarter.cumulativeDistributed)}
                  {quarter.statementNav == null ? <td className="num x-nil">no statement</td> : cell('statementNav', quarter.statementNav)}
                  <td>{quarter.statements ? `${quarter.statements} on file` : 'None on file'}{quarter.estimated ? <small>includes an estimate</small> : null}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td>To date</td>
              <td className="num"><Derived name="Contributions to date" how={() => ({ title: 'Contributions to date', value: money(paidIn), formula: 'Contributions in every quarter shown. It equals Called in the ribbon when the statements on file run from each fund\'s first contribution.', rows: [{ label: 'Called, all investments', value: money(t.called) }] })}>{money(paidIn)}</Derived></td>
              <td className="num"><Derived name="Distributions to date" how={() => ({ title: 'Distributions to date', value: money(paidOut), formula: 'Distributions in every quarter shown.', rows: [{ label: 'Distributed, all investments', value: money(t.distributed) }] })}>{money(paidOut)}</Derived></td>
              <td className="num"><Derived name="Net cash to date" how={() => ({ title: 'Net cash to date', value: money(paidOut - paidIn), formula: 'Distributions less contributions, over every quarter shown. Negative is cash still out.' })} className={paidOut - paidIn < 0 ? 'x-neg' : ''}>{money(paidOut - paidIn)}</Derived></td>
              <td colSpan={4} />
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

// ---------- look-through ----------

function Bars({ title, about, bars, by, investor }: { title: string; about: string; bars: LookBar[]; by: 'issuer' | 'sector' | 'instrument'; investor: Investor }) {
  const host = useSurfaceHost();
  const look = investor.lookthrough;
  return (
    <div className="x-card">
      <h3>{title}</h3>
      <p className="da-note">{about}</p>
      <table className="x-bars">
        <tbody>
          {bars.map((bar) => (
            <tr key={bar.key}>
              <td>{by === 'issuer' && bar.entityId ? <a href={host.href(`/issuers/${bar.entityId}`)}>{bar.label}</a> : bar.label}</td>
              <td><ShareBar pct={bars[0]?.amount ? bar.amount / bars[0].amount * 100 : 0} /></td>
              <td className="num"><Derived name={`${bar.label} look-through`} how={() => lookBarHow(bar, look.rows, by, money(bar.amount), look.more)}>{money(bar.amount)}</Derived></td>
              <td className="num"><Derived name={`${bar.label} share`} how={() => lookBarHow(bar, look.rows, by, pct(bar.pctOfTotal), look.more)}>{pct(bar.pctOfTotal)}</Derived></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LookthroughTab({ investor }: { investor: Investor }) {
  const host = useSurfaceHost();
  const look = investor.lookthrough;
  const [fund, setFund] = useState('all');
  const rows = fund === 'all' ? look.rows : look.rows.filter((row) => row.fundId === fund);
  if (!investor.holdings.length) return <Empty>No commitments, so nothing to look through.</Empty>;
  return (
    <section>
      <div className="da-sechead x-sechead">
        <div>
          <h2>Look-through</h2>
          <p>The investor's share of what each fund holds. The share is its commitment over the fund's total commitments.</p>
        </div>
        <div className="x-headfacts">
          <span><Derived name="Looked through" how={() => lookTotalHow(investor)}>{money(look.total)}</Derived> looked through</span>
          <span><Derived name="Holdings" how={() => lookTotalHow(investor)}>{count(look.positions)}</Derived> holdings</span>
          <span><Derived name="Issuers" how={() => lookTotalHow(investor)}>{count(look.issuers)}</Derived> issuers</span>
        </div>
      </div>
      <div className="da-gridwrap">
        <table className="da-grid x-lookfunds">
          <thead>
            <tr>
              <th>Fund</th><th>Vehicle</th><th className="num">Commitment</th><th className="num">Fund commitments</th><th className="num">Share</th>
              <th className="num">Holdings</th><th className="num">Fund fair value</th><th className="num">Investor's share</th><th className="num">Holdings on file vs NAV</th>
            </tr>
          </thead>
          <tbody>
            {look.funds.map((item) => {
              const holding = investor.holdings.find((h) => h.fundId === item.fundId)!;
              return (
                <tr key={item.fundId}>
                  <td className="x-namecell"><b><a href={host.href(`/funds/${item.fundId}/overview`)}>{item.fundName}</a></b>{item.note ? <small>{item.note}</small> : null}</td>
                  <td>{item.roleLabel || '—'}</td>
                  <td className="num"><Bound {...commitmentBind(holding)} value={money(item.commitment)}>{money(item.commitment)}</Bound></td>
                  <td className="num"><Bound {...fundBind(holding, 'FUND_TOTAL_COMMITMENTS', 'Total Commitments')} value={money(item.fundCommitments)}>{money(item.fundCommitments)}</Bound></td>
                  <td className="num"><Derived name="Share of the fund" how={() => shareHow(holding)}>{pct(item.sharePct, 2)}</Derived></td>
                  <td className="num"><Derived name="Holdings" how={() => lookFundHow(item, 'fundFairValue', look.rows)}>{count(item.positions)}</Derived></td>
                  <td className="num"><Derived name="Fund fair value" how={() => lookFundHow(item, 'fundFairValue', look.rows)}>{money(item.fundFairValue)}</Derived></td>
                  <td className="num"><Derived name="Investor's share" how={() => lookFundHow(item, 'amount', look.rows)}>{money(item.amount)}</Derived></td>
                  <td className="num">
                    <Derived name="Holdings on file vs NAV" how={() => lookFundHow(item, 'coverage', look.rows)}>
                      <span className={item.coveragePct != null && item.coveragePct < 80 ? 'x-warn' : ''}>{pct(item.coveragePct)}</span>
                    </Derived>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {look.funds.some((item) => item.coveragePct != null && item.coveragePct < 80) && (
        <p className="da-note x-below">Where the holdings on file are well under a fund's NAV, its schedule of investments is incomplete and the look-through shows only part of that fund.</p>
      )}
      {look.positions === 0 ? <Empty>None of these funds has holdings on file at the As Of date, or none has total commitments to take a share of.</Empty> : (
        <>
          <div className="x-two">
            <Bars title="By industry" about="The investor's share, grouped by the issuer's Moody's industry." bars={look.bySector} by="sector" investor={investor} />
            <Bars title="By instrument" about="Grouped by the security's instrument type." bars={look.byInstrument} by="instrument" investor={investor} />
          </div>
          <Bars title="Largest issuers" about={`The ${Math.min(look.byIssuer.length, 40)} issuers the investor has most in, across funds.`} bars={look.byIssuer.slice(0, 15)} by="issuer" investor={investor} />
          <div className="da-sechead x-sechead">
            <div><h2>Holdings</h2><p>{look.more ? `The ${look.rows.length} largest of ${look.positions}; the totals above count all of them.` : 'Every holding looked through.'}</p></div>
            <label className="x-pick">Fund <select value={fund} onChange={(event) => setFund(event.target.value)}>
              <option value="all">All funds</option>
              {look.funds.filter((item) => item.positions > 0).map((item) => <option key={item.fundId} value={item.fundId}>{item.fundName}</option>)}
            </select></label>
          </div>
          <div className="da-gridwrap x-gridwrap">
            <table className="da-grid x-look">
              <thead>
                <tr><th>Issuer</th><th>Holding</th><th>Fund</th><th>Industry</th><th>Instrument</th><th className="num">Fund fair value</th><th className="num">Share</th><th className="num">Investor's share</th><th className="num">Of total</th></tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.fundId}-${row.positionId}`}>
                    <td className="x-namecell"><b>{row.issuerId ? <a href={host.href(`/issuers/${row.issuerId}`)}>{row.issuerName}</a> : row.issuerName}</b></td>
                    <td><a href={host.href(`/positions/${row.positionId}`)}>{row.positionName}</a></td>
                    <td>{row.fundName}</td>
                    <td>{industryBind(row) ? <Bound {...industryBind(row)!} value={row.sector}>{row.sector}</Bound> : row.sector}</td>
                    <td>{row.instrument}</td>
                    <td className="num"><Bound {...positionBind(row)} value={money(row.fundFairValue)}>{money(row.fundFairValue)}</Bound></td>
                    <td className="num"><Derived name="Share of the fund" how={() => shareHow(investor.holdings.find((h) => h.fundId === row.fundId)!)}>{pct(row.sharePct, 2)}</Derived></td>
                    <td className="num"><Derived name="Investor's share" how={() => lookRowHow(row)}>{money(row.amount)}</Derived></td>
                    <td className="num"><Derived name="Of total" how={() => ({ title: 'Share of everything looked through', value: pct(row.pctOfTotal), formula: 'The investor\'s share of this holding over the total looked through.', rows: [{ label: 'Investor\'s share', value: money(row.amount) }, { label: 'Looked through', value: money(look.total) }] })}>{pct(row.pctOfTotal)}</Derived></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

// ---------- statements ----------

/** The document on file for a statement: linked to the statement's record, or to its fund and dated at its period end. */
export function documentFor(statement: Statement, documents: DocumentRow[], fundsThatPeriod: number): DocumentRow | null {
  const linked = (document: DocumentRow, id: string) => document.entities.some((entity) => entity.entityId === id);
  return documents.find((document) => linked(document, statement.id))
    || documents.find((document) => linked(document, statement.fundId) && (document.documentDate || '').slice(0, 10) === statement.periodEnd)
    || (fundsThatPeriod === 1 ? documents.find((document) => document.typeCode === 'CAPITAL_ACCOUNT_STATEMENT' && (document.documentDate || '').slice(0, 10) === statement.periodEnd) || null : null);
}

export function StatementsTab({ investor, documents, documentsError }: { investor: Investor; documents: DocumentRow[] | null; documentsError: string | null }) {
  const host = useSurfaceHost();
  const [fund, setFund] = useState('all');
  const funds = useMemo(() => [...new Map(investor.statements.map((statement) => [statement.fundId, statement.fundName])).entries()], [investor]);
  const perPeriod = useMemo(() => {
    const out = new Map<string, number>();
    for (const statement of investor.statements) out.set(statement.periodEnd, (out.get(statement.periodEnd) || 0) + 1);
    return out;
  }, [investor]);
  const rows = fund === 'all' ? investor.statements : investor.statements.filter((statement) => statement.fundId === fund);
  const missing = investor.holdings.filter((holding) => holding.missingPeriods.length > 0);
  const addHref = host.href(`/documents?link=${investor.profile.id}`);
  const figure = (statement: Statement, key: 'opening' | 'contributions' | 'distributions' | 'pnl' | 'carry' | 'closing' | 'contributedItd' | 'unfunded') => (
    <td className="num"><Bound {...statementBind(statement, key)} value={exact(statement[key])}>{exact(statement[key])}</Bound></td>
  );
  return (
    <section>
      <div className="da-sechead x-sechead">
        <div>
          <h2>Capital account statements</h2>
          <p>Each statement (PCAP) on file: one per fund and period. Figures are whole dollars as the statement gives them.</p>
        </div>
        <div className="x-headacts">
          {funds.length > 1 && (
            <label className="x-pick">Fund <select value={fund} onChange={(event) => setFund(event.target.value)}>
              <option value="all">All funds</option>
              {funds.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></label>
          )}
          <a className="btn btn-sm" href={addHref}>Add a statement document</a>
          <a className="btn btn-sm" href={host.href('/imports')}>Load statement figures</a>
        </div>
      </div>
      {missing.length > 0 && (
        <div className="x-card x-missing">
          <h3>Not on file</h3>
          <p className="da-note">A statement is expected for each quarter end from the first statement, or the commitment date, to the As Of date.</p>
          <ul>
            {missing.map((holding) => (
              <li key={holding.commitmentId}>
                <b>{holding.fundName}</b>: {holding.missingPeriods.length > 6
                  ? `${holding.missingPeriods.length} quarters, ${day(holding.missingPeriods[0])} to ${day(holding.missingPeriods[holding.missingPeriods.length - 1])}`
                  : holding.missingPeriods.map((period) => day(period)).join(', ')}
                {holding.source !== 'STATEMENT' ? ' (no statement at all, so its figures are estimated)' : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      {documentsError && <p className="da-note x-below" role="status">The documents could not be read ({documentsError}), so the Document column may be incomplete.</p>}
      {!investor.statements.length ? (
        <Empty>No capital account statement is on file for this investor. Load the figures through Load data (they map onto Capital Account records), and add the statement itself as a document.</Empty>
      ) : (
        <div className="da-gridwrap x-gridwrap">
          <table className="da-grid x-stmts">
            <thead>
              <tr>
                <th>Period</th><th>Fund</th><th className="num">Opening</th><th className="num">Contributions</th><th className="num">Distributions</th>
                <th className="num">Profit or loss</th><th className="num">Carried interest</th><th className="num">Closing</th>
                <th className="num">Contributed to date</th><th className="num">Unfunded</th><th>Rolls</th><th>Document</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((statement) => {
                const document = documents ? documentFor(statement, documents, perPeriod.get(statement.periodEnd) || 0) : null;
                return (
                  <tr key={statement.id}>
                    <td><b><a href={host.href(`/capital_accounts/${statement.id}`)}>{statement.periodLabel}</a></b><small><Bound {...statementBind(statement, 'periodEnd')} value={day(statement.periodEnd)}>{day(statement.periodEnd)}</Bound></small></td>
                    <td>{statement.fundName}</td>
                    {figure(statement, 'opening')}
                    {figure(statement, 'contributions')}
                    {figure(statement, 'distributions')}
                    {figure(statement, 'pnl')}
                    {figure(statement, 'carry')}
                    {figure(statement, 'closing')}
                    {figure(statement, 'contributedItd')}
                    {figure(statement, 'unfunded')}
                    <td>
                      <Derived name="Roll forward" how={() => rollHow(statement)}>
                        <span className={`da-st ${statement.rolls == null ? 'na' : statement.rolls ? 'ok' : 'breach'}`}>{statement.rolls == null ? 'Not checked' : statement.rolls ? 'Rolls' : 'Does not roll'}</span>
                      </Derived>
                    </td>
                    <td>
                      {documents == null ? <span className="x-nil">Reading…</span>
                        : document ? <a href={host.href(`/documents/${document.id}`)}>{document.title}</a>
                          : <a className="x-add" href={host.href(`/documents?link=${statement.id}`)}>Add the document</a>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="da-note x-below">
        A document is matched to a statement when it is linked to the statement's record, or linked to the fund and dated at the period end.
      </p>
    </section>
  );
}

// ---------- structure ----------

export function StructureTab({ investor }: { investor: Investor }) {
  const host = useSurfaceHost();
  const p = investor.profile;
  const programs = useMemo(() => {
    const out = new Map<string, { id: string | null; name: string; rows: Holding[] }>();
    for (const holding of investor.holdings) {
      const key = holding.programId || holding.fundId;
      const held = out.get(key) || { id: holding.programId, name: holding.programName || holding.fundName, rows: [] };
      held.rows.push(holding);
      out.set(key, held);
    }
    return [...out.values()];
  }, [investor]);
  const holdingGaps = investor.holdings.filter((holding) => holding.gaps.length > 0);
  return (
    <section>
      <div className="da-sechead x-sechead">
        <div><h2>Structure</h2><p>How the investor is in each fund: the fund program, the vehicle it comes in through, and the share of that vehicle it holds.</p></div>
      </div>
      {!investor.holdings.length ? <Empty>No commitments are recorded for this investor.</Empty> : (
        <div className="da-gridwrap x-gridwrap">
          <table className="da-grid x-structure">
            <thead>
              <tr>
                <th>Fund program and vehicle</th><th>Vehicle role</th><th>Strategy</th><th className="num">Commitment</th><th>Committed</th>
                <th className="num">Vehicle commitments</th><th className="num">Share of vehicle</th><th className="num">Ownership per statement</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {programs.map((program) => (
                <Fragment key={program.id || program.name}>
                  <tr className="x-grouprow">
                    <td colSpan={9}>
                      {program.id ? <a href={host.href(`/funds/${program.id}/overview`)}>{program.name}</a> : program.name}
                      <small>{program.id ? `Fund program · ${program.rows.length} vehicle${program.rows.length === 1 ? '' : 's'} held` : 'A fund with no program above it'}</small>
                    </td>
                  </tr>
                  {program.rows.map((holding) => (
                    <tr key={holding.commitmentId}>
                      <td className="x-namecell x-indent">
                        <b><a href={host.href(`/funds/${holding.fundId}/overview`)}>{holding.fundName}</a></b>
                        <small><a href={host.href(`/investor-commitments/${holding.commitmentId}`)}>{holding.commitmentName}</a></small>
                      </td>
                      <td><Bound {...fundBind(holding, 'FUND_VEHICLE_ROLE', 'Vehicle Role')} value={holding.roleLabel || ''}><span className={`x-tag${holding.roleCode === 'CO_INVEST' ? ' co' : ''}${holding.roleLabel ? '' : ' na'}`}>{holding.roleLabel || 'Not recorded'}</span></Bound></td>
                      <td><Bound {...fundBind(holding, 'FUND_STRATEGY', 'Strategy')} value={holding.strategyLabel || ''}>{holding.strategyLabel || 'Not recorded'}</Bound></td>
                      <td className="num"><Bound {...commitmentBind(holding)} value={money(holding.commitment)}>{money(holding.commitment)}</Bound></td>
                      <td><Bound {...commitmentBind(holding, 'COMMITMENT_DATE', 'Commitment Date')} value={day(holding.commitmentDate)}>{day(holding.commitmentDate) || 'Not recorded'}</Bound></td>
                      <td className="num"><Bound {...fundBind(holding, 'FUND_TOTAL_COMMITMENTS', 'Total Commitments')} value={money(holding.fundCommitments)}>{money(holding.fundCommitments)}</Bound></td>
                      <td className="num"><Derived name="Share of the fund" how={() => shareHow(holding)}>{pct(holding.sharePct, 2)}</Derived></td>
                      <td className="num">
                        {holding.statementId
                          ? <Bound {...statementBind({ id: holding.statementId, name: `${holding.fundName} statement` }, 'ownershipPct')} value={pct(holding.ownershipPct, 2)}>{pct(holding.ownershipPct, 2)}</Bound>
                          : <span className="x-nil">no statement</span>}
                      </td>
                      <td>
                        <Bound {...commitmentBind(holding, 'COMMITMENT_STATUS', 'Status')} value={holding.statusLabel || ''}><span className={`da-st ${holding.status === 'PAST_DUE' ? 'breach' : holding.status ? 'ok' : 'na'}`}>{holding.statusLabel || 'Not recorded'}</span></Bound>
                        {holding.pastDue ? <small><Bound {...commitmentBind(holding, 'COMMITMENT_PAST_DUE', 'Past Due')} value={money(holding.pastDue)}>{money(holding.pastDue)}</Bound> past due</small> : null}
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="x-two x-gaps">
        <div className="x-card">
          <h3>Missing on the investor</h3>
          {p.gaps.length === 0 ? <p className="da-note">Every profile field is recorded.</p> : (
            <>
              <p className="da-note">Fill these in the ribbon above, or on the investor's record.</p>
              <ul>{p.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>
            </>
          )}
        </div>
        <div className="x-card">
          <h3>Missing on its investments</h3>
          {holdingGaps.length === 0 ? <p className="da-note">Every investment has a statement on file, a vehicle role, a strategy and a share of its fund.</p> : (
            <ul>
              {holdingGaps.map((holding) => (
                <li key={holding.commitmentId}>
                  <b><a href={host.href(`/funds/${holding.fundId}`)}>{holding.fundName}</a></b>
                  <ul>
                    {holding.gaps.map((gap) => <li key={gap}>{gap}</li>)}
                    {holding.source === 'STATEMENT' && holding.missingPeriods.length > 0 && <li>{holding.missingPeriods.length} quarterly statement{holding.missingPeriods.length === 1 ? '' : 's'} not on file</li>}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

export function tabCount(investor: Investor, tab: TabKey): string | null {
  if (tab === 'investments') return String(investor.holdings.length);
  if (tab === 'statements') return String(investor.statements.length);
  if (tab === 'lookthrough') return investor.lookthrough.positions ? String(investor.lookthrough.positions) : null;
  if (tab === 'structure') {
    const gaps = investor.profile.gaps.length + investor.holdings.filter((holding) => holding.gaps.length > 0).length;
    return gaps ? `${gaps} to fix` : null;
  }
  return null;
}
