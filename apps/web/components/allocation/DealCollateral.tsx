'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { domainHref } from '@/lib/domain-routes';
import { attrBind } from '@/components/detail/InspectValue';
import { Bound, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  byBalance,
  formatAttr,
  formatFigure,
  money,
  numberOf,
  percent,
  type CollateralAttr,
  type CollateralRecord,
  type PoolFigure,
} from '@/lib/collateral-view';
import { collateralTab, collateralView, loadCollateral, COLLATERAL_TAB, RECORD_CAP, type Pool } from '@/lib/deal-tabs/collateral';

export { COLLATERAL_TAB };

export function DealCollateral({ dealId, dealName }: { dealId: string; dealName: string }) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const [pool, setPool] = useState<Pool | null>(null);
  const [noType, setNoType] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const latest = useLatestRequest();

  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await loadCollateral(pageRun(request.signal), { dealId, asOfDate, knowledgeDate }, request.current);
    if (result == null || !request.current(result) || 'aborted' in result) return;
    if ('error' in result) { setError(result.error); setLoading(false); return; }
    setNoType(result.value.noType);
    setPool(result.value.pool);
    setLoading(false);
  }, [asOfDate, dealId, knowledgeDate, latest]);

  useEffect(() => { void load(); }, [load]);

  const view = useMemo(() => collateralView(pool), [pool]);

  usePublishTab('collateral', useMemo(
    () => collateralTab({ loading, pool, noType, view, asOfDate }),
    [loading, pool, noType, view, asOfDate],
  ));

  const recordBind = (record: CollateralRecord, attr: CollateralAttr) => attrBind(record.id, pool?.domainCode || '', attr.code, attr.name, record.name);

  const figureHow = (figure: PoolFigure): Derivation => {
    const rows = byBalance(pool?.records || [], view?.balance || null)
      .filter((record) => numberOf(record.values[figure.attr.code]) != null)
      .slice(0, 12)
      .map((record) => ({ label: record.name, value: formatAttr(figure.attr, record.values[figure.attr.code]), bind: recordBind(record, figure.attr) }));
    return {
      title: figure.attr.name,
      value: formatFigure(figure),
      formula: figure.kind === 'SUM'
        ? `${figure.attr.name} added up over the ${figure.counted} records linked to ${dealName} that hold one.`
        : `${figure.attr.name} on each record, weighted by its ${figure.weightName}, over the ${figure.counted} records that hold both.`,
      rows,
      more: Math.max(0, figure.counted - rows.length),
    };
  };

  if (loading && !pool) return <div className="xp-empty">Loading collateral…</div>;
  if (error) return <div className="xp-error">{error}</div>;
  if (noType) return <div className="xp-empty">This deal does not name a collateral type. Set Collateral Type on the deal to see its pool.</div>;
  if (!pool || !view) return null;

  const shown = showAll ? view.sorted : view.sorted.slice(0, RECORD_CAP);
  const sums = view.figures.filter((f) => f.kind === 'SUM');
  const averages = view.figures.filter((f) => f.kind === 'WEIGHTED_AVG');

  return (
    <>
      <div className="da cb">
        <section className="da-sec">
          <div className="da-sechead">
            <h2>{pool.domainName} pool</h2>
            <p>
              <Bound bind={attrBind(dealId, 'DEAL', 'DEAL_COLLATERAL_TYPE', 'Collateral Type', dealName)} value={pool.domainCode}>{pool.domainName}</Bound>
              {' '}linked to this deal, as of {asOfDate}.
            </p>
          </div>
          <div className="cb-tiles">
            <div className="cb-tile">
              <span>Records</span>
              <strong>
                <Derived name="Records in the pool" how={() => ({
                  title: 'Records in the pool',
                  value: String(pool.records.length),
                  formula: `Every ${pool.domainName} record linked to ${dealName}, as of ${asOfDate}.`,
                  rows: view.sorted.slice(0, 12).map((record) => ({ label: record.name, value: view.balance ? formatAttr(view.balance, record.values[view.balance.code]) : record.code, bind: view.balance ? recordBind(record, view.balance) : null })),
                  more: Math.max(0, pool.records.length - 12),
                })}>{pool.records.length}</Derived>
              </strong>
            </div>
            {[...sums, ...averages].map((figure) => (
              <div className="cb-tile" key={figure.attr.code}>
                <span>{figure.kind === 'SUM' ? figure.attr.name : `${figure.attr.name.replace(/^Weighted Average /, '')}, weighted`}</span>
                <strong><Derived name={figure.attr.name} how={() => figureHow(figure)}>{formatFigure(figure)}</Derived></strong>
              </div>
            ))}
          </div>
        </section>

        {view.balance && view.breakdowns.length > 0 && (
          <section className="da-sec">
            <div className="da-sechead">
              <h2>Strata</h2>
              <p>{view.balance.name} by each field, as a share of the whole pool.</p>
            </div>
            <div className="cb-strata">
              {view.breakdowns.map(({ field, rows }) => (
                <div className="cb-stratum" key={field.code}>
                  <h3>{field.name}</h3>
                  <table className="cb-strat">
                    <tbody>
                      {rows.map((row) => {
                        const members = pool.records.filter((record) => row.ids.includes(record.id));
                        const how = (what: string, value: string): Derivation => ({
                          title: `${row.value}: ${what}`,
                          value,
                          formula: what === 'share'
                            ? `${view.balance!.name} of the ${row.count} records whose ${field.name} is ${row.value}, over the whole pool's ${money(view.figures.find((f) => f.attr.code === view.balance!.code)?.value)}.`
                            : `${view.balance!.name} added up over the ${row.count} records whose ${field.name} is ${row.value}.`,
                          rows: byBalance(members, view.balance).slice(0, 12).map((record) => ({ label: record.name, value: formatAttr(view.balance!, record.values[view.balance!.code]), bind: recordBind(record, view.balance!) })),
                          more: Math.max(0, members.length - 12),
                        });
                        return (
                          <tr key={row.value}>
                            <td className="cb-strat-name">{row.value}</td>
                            <td className="cb-strat-bar"><span className="da-bar"><i style={{ width: `${Math.min(100, row.share)}%` }} /></span></td>
                            <td className="num"><Derived name={`${row.value} share`} how={() => how('share', percent(row.share))}>{percent(row.share)}</Derived></td>
                            <td className="num"><Derived name={`${row.value} balance`} how={() => how('balance', money(row.balance))}>{money(row.balance)}</Derived></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="da-sec">
          <div className="da-sechead">
            <h2>Collateral tape</h2>
            <p>Largest {view.balance ? view.balance.name.toLowerCase() : 'record'} first. Right-click any value for its sources.</p>
          </div>
          {pool.records.length === 0 ? (
            <div className="xp-empty">No {pool.domainName.toLowerCase()} records are linked to this deal as of {asOfDate}.</div>
          ) : (
            <div className="cb-frame">
              <table className="cb-tape">
                <thead>
                  <tr>
                    <th>{pool.domainName}</th>
                    {view.columns.map((attr) => <th key={attr.code} className={attr.dataType === 'STRING' ? '' : 'num'} title={attr.description || undefined}>{attr.name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((record) => (
                    <tr key={record.id}>
                      <td className="cb-name"><Link href={`${domainHref(pool.domainCode)}/${record.id}`}>{record.name}</Link></td>
                      {view.columns.map((attr) => (
                        <td key={attr.code} className={attr.dataType === 'STRING' ? '' : 'num'}>
                          {record.values[attr.code]
                            ? <Bound bind={recordBind(record, attr)} value={record.values[attr.code]}>{formatAttr(attr, record.values[attr.code])}</Bound>
                            : <span className="cb-nil">—</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Pool, {pool.records.length} records</td>
                    {view.columns.map((attr) => {
                      const figure = view.figures.find((f) => f.attr.code === attr.code);
                      return (
                        <td key={attr.code} className={attr.dataType === 'STRING' ? '' : 'num'}>
                          {figure ? <Derived name={attr.name} how={() => figureHow(figure)}>{formatFigure(figure)}</Derived> : null}
                        </td>
                      );
                    })}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {view.sorted.length > RECORD_CAP && (
            <button type="button" className="btn btn-sm cb-more" onClick={() => setShowAll((value) => !value)}>
              {showAll ? `Show the largest ${RECORD_CAP}` : `Show all ${view.sorted.length} records`}
            </button>
          )}
        </section>
      </div>
    </>
  );
}
