'use client';

import { useEffect, useMemo, useState } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { day, money, multiple, pct, yearOf } from '../lib/format';
import { cellHow, investorFigureHow, investorRatioHow, pipelineTotalHow, profileBind, strategyChipHow, totalRatioHow } from '../lib/how';
import type { Pipeline, PipelineRow } from '../lib/types';
import { Bound, Derived, ShareBar } from './common';

type SortKey = 'name' | 'commitment' | 'called' | 'unfunded' | 'distributed' | 'nav' | 'tvpi' | 'aum';

const KYC_TONE: Record<string, string> = { CLEARED: 'ok', IN_REVIEW: 'near', REFRESH_DUE: 'near', NOT_STARTED: 'breach' };
const NO_TYPE = 'NONE';

/** The investors a search, a type, a strategy and the two switches leave. The matrix counts on the same rule. */
export function filterRows(rows: PipelineRow[], filter: { query: string; type: string; strategy: string; coInvest: boolean; gaps: boolean }): PipelineRow[] {
  const needle = filter.query.trim().toLowerCase();
  return rows.filter((row) => {
    const p = row.profile;
    if (needle && !`${p.name} ${p.code} ${p.typeLabel || ''} ${p.domicileLabel || ''} ${p.consultant || ''} ${row.strategies.map((group) => group.label).join(' ')}`.toLowerCase().includes(needle)) return false;
    if (filter.type !== 'all' && (p.typeCode || NO_TYPE) !== filter.type) return false;
    if (filter.strategy !== 'all' && !row.strategies.some((group) => group.code === filter.strategy)) return false;
    if (filter.coInvest && !(row.totals.coInvestCommitment > 0)) return false;
    if (filter.gaps && !row.gaps.length) return false;
    return true;
  });
}

export function PipelineView({ pipeline, owners, strategy, onStrategy, onShown }: {
  pipeline: Pipeline;
  /** Who covers each investor, by investor id. */
  owners: Record<string, string>;
  strategy: string;
  onStrategy: (code: string) => void;
  /** Told which investors the filters leave, so the assistant is told the same rows the screen shows. */
  onShown: (rows: PipelineRow[]) => void;
}) {
  const host = useSurfaceHost();
  const [query, setQuery] = useState('');
  const [type, setType] = useState('all');
  const [coInvest, setCoInvest] = useState(false);
  const [gaps, setGaps] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'commitment', dir: -1 });

  const searched = useMemo(() => filterRows(pipeline.investors, { query, type: 'all', strategy: 'all', coInvest, gaps }), [pipeline, query, coInvest, gaps]);
  const visible = useMemo(() => filterRows(pipeline.investors, { query, type, strategy, coInvest, gaps }), [pipeline, query, type, strategy, coInvest, gaps]);
  const types = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of pipeline.investors) seen.set(row.profile.typeCode || NO_TYPE, row.profile.typeLabel || 'No type recorded');
    return [...seen.entries()].map(([code, label]) => ({ code, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [pipeline]);

  const rows = useMemo(() => [...visible].sort((left, right) => {
    const value = (row: PipelineRow): string | number => (sort.key === 'name' ? row.profile.name : sort.key === 'aum' ? row.profile.aum ?? -1 : sort.key === 'tvpi' ? row.totals.tvpi ?? -1 : row.totals[sort.key]);
    const a = value(left);
    const b = value(right);
    const compared = typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b) : Number(a) - Number(b);
    return compared * sort.dir || left.profile.name.localeCompare(right.profile.name);
  }), [visible, sort]);

  useEffect(() => { onShown(rows); }, [rows, onShown]);

  const total = (pick: (row: PipelineRow) => number) => rows.reduce((sum, row) => sum + pick(row), 0);
  const shown = {
    commitment: total((row) => row.totals.commitment), called: total((row) => row.totals.called), unfunded: total((row) => row.totals.unfunded),
    distributed: total((row) => row.totals.distributed), nav: total((row) => row.totals.nav),
  };
  const shownTvpi = shown.called > 0 ? (shown.nav + shown.distributed) / shown.called : null;
  const scope = rows.length === pipeline.investors.length ? 'all investors' : 'investors shown';
  const maxCell = Math.max(1, ...types.flatMap((item) => pipeline.strategies.map((s) => searched.filter((row) => (row.profile.typeCode || NO_TYPE) === item.code && row.strategies.some((group) => group.code === s.code)).length)));

  const header = (key: SortKey, label: string, numeric = true) => (
    <th className={numeric ? 'num' : ''} aria-sort={sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="x-sort" onClick={() => setSort((current) => (current.key === key ? { key, dir: current.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' ? 1 : -1 }))}>
        {label}{sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );
  const pick = (nextType: string, nextStrategy: string) => {
    const same = type === nextType && strategy === nextStrategy;
    setType(same ? 'all' : nextType);
    onStrategy(same ? 'all' : nextStrategy);
  };

  return (
    <>
      <header className="da-ribbon">
        <div className="da-title">
          <span className="da-chip">Investors</span>
          <h1>Investor pipeline</h1>
          <p>Every investor, what it has committed, paid in and been paid back across the funds, and the strategies it is in. Open one for its investments, statements and look-through.</p>
        </div>
        <div className="da-facts six">
          <div className="da-fact big"><span>Investors</span><strong><Derived name="Investors" how={() => ({ title: 'Investors', value: String(rows.length), formula: `Investor records ${rows.length === pipeline.investors.length ? 'on file' : `matching the filters, of ${pipeline.investors.length} on file`}.`, rows: rows.slice(0, 12).map((row) => ({ label: row.profile.name, value: money(row.totals.commitment) })), more: Math.max(0, rows.length - 12) || undefined })}>{rows.length}</Derived></strong></div>
          <div className="da-fact"><span>Commitment</span><strong><Derived name="Commitment" how={() => pipelineTotalHow(pipeline, rows, 'commitment', shown.commitment)}>{money(shown.commitment)}</Derived></strong></div>
          <div className="da-fact"><span>Called</span><strong><Derived name="Called" how={() => pipelineTotalHow(pipeline, rows, 'called', shown.called)}>{money(shown.called)}</Derived></strong>
            <small><Derived name="Share called" how={() => totalRatioHow('calledPct', shown, pct(shown.commitment ? shown.called / shown.commitment * 100 : null), scope)}>{pct(shown.commitment ? shown.called / shown.commitment * 100 : null)}</Derived> of commitment</small></div>
          <div className="da-fact"><span>Distributed</span><strong><Derived name="Distributed" how={() => pipelineTotalHow(pipeline, rows, 'distributed', shown.distributed)}>{money(shown.distributed)}</Derived></strong></div>
          <div className="da-fact"><span>NAV</span><strong><Derived name="NAV" how={() => pipelineTotalHow(pipeline, rows, 'nav', shown.nav)}>{money(shown.nav)}</Derived></strong></div>
          <div className="da-fact"><span>TVPI</span><strong><Derived name="TVPI" how={() => totalRatioHow('tvpi', shown, multiple(shownTvpi), scope)}>{multiple(shownTvpi)}</Derived></strong></div>
        </div>
      </header>

      <div className="pipe-board">
        <table className="pipe-mx" aria-label="Investors by type and strategy">
          <thead>
            <tr>
              <th><button type="button" className="hb" aria-pressed={type === 'all' && strategy === 'all'} onClick={() => { setType('all'); onStrategy('all'); }}>Investor type<span className="sx">All strategies</span></button></th>
              {pipeline.strategies.map((s) => {
                const inStrategy = searched.filter((row) => row.strategies.some((group) => group.code === s.code));
                return (
                  <th key={s.code}>
                    <button type="button" className="hb" aria-pressed={type === 'all' && strategy === s.code} onClick={() => pick('all', s.code)}>
                      {s.label}<span className="sx">{inStrategy.length} investor{inStrategy.length === 1 ? '' : 's'}</span>
                    </button>
                  </th>
                );
              })}
              <th>All strategies</th>
            </tr>
          </thead>
          <tbody>
            {types.map((item) => {
              const ofType = searched.filter((row) => (row.profile.typeCode || NO_TYPE) === item.code);
              return (
                <tr key={item.code}>
                  <th><button type="button" className="hb" aria-pressed={type === item.code && strategy === 'all'} onClick={() => pick(item.code, 'all')}>{item.label}<span className="sx">{ofType.length} investor{ofType.length === 1 ? '' : 's'}</span></button></th>
                  {pipeline.strategies.map((s) => {
                    const cell = ofType.filter((row) => row.strategies.some((group) => group.code === s.code));
                    return (
                      <td key={s.code}>
                        <button type="button" className={`cb ${cell.length ? '' : 'zero'}`} style={{ ['--t' as string]: cell.length / maxCell }} aria-pressed={type === item.code && strategy === s.code} onClick={() => pick(item.code, s.code)}>
                          <Derived name={`${item.label} in ${s.label}`} how={() => cellHow(`${item.label} in ${s.label}`, cell, s.code)}>
                            <span className="n">{cell.length}</span>
                            <span className="d">{cell.length ? money(cell.reduce((sum, row) => sum + (row.strategies.find((group) => group.code === s.code)?.commitment ?? 0), 0)) : 'none'}</span>
                          </Derived>
                        </button>
                      </td>
                    );
                  })}
                  <td className="tc">
                    <button type="button" className="cb" aria-pressed={type === item.code && strategy === 'all'} onClick={() => pick(item.code, 'all')}>
                      <Derived name={`${item.label}, all strategies`} how={() => cellHow(`${item.label}, all strategies`, ofType, null)}>
                        <span className="n">{ofType.length}</span>
                        <span className="d">{money(ofType.reduce((sum, row) => sum + row.totals.commitment, 0))}</span>
                      </Derived>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="pipe-tools">
        <div className="l">
          <input className="pipe-search" type="search" placeholder="Search investor, type, domicile or consultant" aria-label="Search investors" value={query} onChange={(event) => setQuery(event.target.value)} />
          <button type="button" className="pipe-chip" aria-pressed={coInvest} onClick={() => setCoInvest((value) => !value)}>In a co-invest vehicle</button>
          <button type="button" className="pipe-chip" aria-pressed={gaps} onClick={() => setGaps((value) => !value)}>Missing data</button>
          {type !== 'all' && <button type="button" className="pipe-chip on" onClick={() => setType('all')}>{types.find((item) => item.code === type)?.label} ×</button>}
          {strategy !== 'all' && <button type="button" className="pipe-chip on" onClick={() => onStrategy('all')}>{pipeline.strategies.find((s) => s.code === strategy)?.label || strategy} ×</button>}
        </div>
        <div className="r"><span className="da-note">Showing {rows.length} of {pipeline.investors.length} investors · as of {day(pipeline.asOf)}</span></div>
      </div>

      <div className="da-gridwrap x-gridwrap">
        <table className="da-grid x-pipe">
          <thead>
            <tr>
              {header('name', 'Investor', false)}
              <th>Strategies</th>
              {header('commitment', 'Commitment')}
              {header('called', 'Called')}
              {header('unfunded', 'Unfunded')}
              {header('distributed', 'Distributed')}
              {header('nav', 'NAV')}
              {header('tvpi', 'TVPI')}
              {header('aum', 'Assets')}
              <th>Relationship</th>
              <th>Data</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const p = row.profile;
              const t = row.totals;
              const href = `${host.basePath}?investor=${p.id}`;
              const estimated = t.estimatedInvestments > 0;
              return (
                <tr key={p.id} className="x-rowlink" onClick={() => host.navigate(href)}>
                  <td className="x-namecell">
                    <b><SurfaceLink href={href} onClick={(event) => event.stopPropagation()}>{p.name}</SurfaceLink></b>
                    <small>
                      <Bound {...profileBind(p, 'type')} value={p.typeLabel || ''}>{p.typeLabel || 'No type'}</Bound>
                      {' · '}<Bound {...profileBind(p, 'domicile')} value={p.domicileLabel || ''}>{p.domicileLabel || 'No domicile'}</Bound>
                      {' · '}<Bound {...profileBind(p, 'tax')} value={p.taxStatusLabel || ''}>{p.taxStatusLabel || 'No tax status'}</Bound>
                    </small>
                  </td>
                  <td>
                    {row.strategies.length === 0 && <span className="x-nil">No commitments</span>}
                    <span className="x-chips">
                      {row.strategies.map((group) => (
                        <Derived key={group.code} name={`${group.label} share`} how={() => strategyChipHow(row, group)}>
                          <span className={`x-strat${strategy === group.code ? ' on' : ''}`}>{group.label} {pct(group.sharePct, 0)}</span>
                        </Derived>
                      ))}
                      {row.roles.filter((group) => group.code === 'CO_INVEST' || group.code === 'SMA').map((group) => (
                        <Derived key={group.code} name={group.label} how={() => ({ title: `${group.label}, ${p.name}`, value: money(group.commitment), formula: `Commitment through a ${group.label.toLowerCase()}: ${group.investments} investment${group.investments === 1 ? '' : 's'}, ${pct(group.sharePct)} of the investor's commitment. The vehicle role is recorded on the fund.` })}>
                          <span className="x-tag">{group.label}</span>
                        </Derived>
                      ))}
                    </span>
                  </td>
                  <td className="num"><Derived name="Commitment" how={() => investorFigureHow(row, 'commitment')}>{money(t.commitment)}</Derived></td>
                  <td className="num">
                    <Derived name="Called" how={() => investorFigureHow(row, 'called')} className={estimated ? 'x-est' : ''}>{money(t.called)}</Derived>
                    <ShareBar pct={t.calledPct} />
                  </td>
                  <td className="num"><Derived name="Unfunded" how={() => investorFigureHow(row, 'unfunded')} className={estimated ? 'x-est' : ''}>{money(t.unfunded)}</Derived></td>
                  <td className="num"><Derived name="Distributed" how={() => investorFigureHow(row, 'distributed')} className={estimated ? 'x-est' : ''}>{money(t.distributed)}</Derived></td>
                  <td className="num"><Derived name="NAV" how={() => investorFigureHow(row, 'nav')} className={estimated ? 'x-est' : ''}>{money(t.nav)}</Derived></td>
                  <td className="num"><Derived name="TVPI" how={() => investorRatioHow(row)}>{multiple(t.tvpi)}</Derived></td>
                  <td className="num x-nowrap">
                    <Bound {...profileBind(p, 'aum')} value={money(p.aum)}>{money(p.aum)}</Bound>
                    <small title="Private markets target"><Bound {...profileBind(p, 'pmTarget')} value={pct(p.pmTargetPct)}>{pct(p.pmTargetPct)}</Bound> PM target</small>
                  </td>
                  <td className="x-wide">
                    <Bound {...profileBind(p, 'kyc')} value={p.kycStatusLabel || ''}><span className={`da-st ${KYC_TONE[p.kycStatusCode || ''] || 'na'}`}>{p.kycStatusLabel || 'No KYC status'}</span></Bound>
                    <small>
                      since <Bound {...profileBind(p, 'since')} value={day(p.since)}>{yearOf(p.since) || '—'}</Bound>
                      {p.consultant ? <> · <Bound {...profileBind(p, 'consultant')} value={p.consultant}>{p.consultant}</Bound></> : null}
                    </small>
                    {owners[p.id] && <small>Covered by {owners[p.id]}</small>}
                  </td>
                  <td className="x-wide">
                    {row.gaps.length === 0
                      ? <span className="da-st ok">Complete</span>
                      : <span className="da-st near" title={row.gaps.join('\n')}>{row.gaps.length} to fix</span>}
                    {row.gaps[0] && <small>{row.gaps[0]}</small>}
                  </td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={11} className="x-none">No investors match these filters.</td></tr>}
          </tbody>
          {rows.length > 1 && (
            <tfoot>
              <tr>
                <td colSpan={2}>{rows.length} investors</td>
                <td className="num"><Derived name="Commitment" how={() => pipelineTotalHow(pipeline, rows, 'commitment', shown.commitment)}>{money(shown.commitment)}</Derived></td>
                <td className="num"><Derived name="Called" how={() => pipelineTotalHow(pipeline, rows, 'called', shown.called)}>{money(shown.called)}</Derived></td>
                <td className="num"><Derived name="Unfunded" how={() => pipelineTotalHow(pipeline, rows, 'unfunded', shown.unfunded)}>{money(shown.unfunded)}</Derived></td>
                <td className="num"><Derived name="Distributed" how={() => pipelineTotalHow(pipeline, rows, 'distributed', shown.distributed)}>{money(shown.distributed)}</Derived></td>
                <td className="num"><Derived name="NAV" how={() => pipelineTotalHow(pipeline, rows, 'nav', shown.nav)}>{money(shown.nav)}</Derived></td>
                <td className="num"><Derived name="TVPI" how={() => totalRatioHow('tvpi', shown, multiple(shownTvpi), scope)}>{multiple(shownTvpi)}</Derived></td>
                <td colSpan={3} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <p className="x-legend">
        <span><i className="x-estmark" /> A figure in italics includes an investment with no capital account statement on file, estimated as its commitment share of the fund.</span>
        <span>Right-click any figure for its sources or how it is worked out.</span>
      </p>
    </>
  );
}
