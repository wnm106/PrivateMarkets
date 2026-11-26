'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { graphqlQuery } from '@/lib/graphql';
import { attributeText } from '@/lib/experience';
import { domainHref } from '@/lib/domain-routes';
import { attrBind } from '@/components/detail/InspectValue';
import { Bound, Derived, DerivationLayer, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  byBalance, formatAttr, formatFigure, money, numberOf, percent, poolColumns, poolFigures, primaryBalance, strata, strataFields,
  type CollateralAttr, type CollateralRecord, type PoolFigure,
} from '@/lib/collateral-view';

export const COLLATERAL_TAB = {
  label: 'Collateral',
  purpose: 'The pool of collateral the facility lends against: its size, its averages, how it breaks down, and every record in it.',
};

const HOW_TO_READ = 'collateralType is the kind of collateral the deal lends against. totals add up each summed field over every record linked to the deal; averages are weighted by the field named in weightedBy. strata break the pool\'s balance (balanceField) down by each listed field, as a share of the whole pool, largest first. records lists the largest records first, capped at 60. Eligibility and advance rates are on the Borrowing base tab, not here.';

const POOL = `
  query DealCollateralPool($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributes }
    domainTypes { domainCode domainName }
  }
`;

const RECORDS = `
  query DealCollateralRecords($domainCode: String!, $asOfDate: Date, $knowledgeDate: DateTime) {
    attributeRegister(domainCode: $domainCode) {
      attributeCode attributeName dataType description displaySection displayGroup aggregationType weightAttributeCode listValues isVisible
    }
    entities(filter: { domainCode: $domainCode, isActive: true }, pagination: { first: 1000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityCode entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
  }
`;

interface AttrRow {
  attributeCode: string;
  attributeName: string;
  dataType: string;
  description?: string | null;
  displaySection?: string | null;
  displayGroup?: number | null;
  aggregationType?: string | null;
  weightAttributeCode?: string | null;
  listValues?: string[] | null;
  isVisible: boolean;
}

interface Pool {
  domainCode: string;
  domainName: string;
  attrs: CollateralAttr[];
  records: CollateralRecord[];
}

const RECORD_CAP = 60;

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
    const dates = { asOfDate: asOfDate || undefined, knowledgeDate: knowledgeDate || undefined };
    const head = await graphqlQuery<{ deal: { attributes: Record<string, unknown> } | null; domainTypes: Array<{ domainCode: string; domainName: string }> }>(
      POOL, { dealId, ...dates }, 'network-only', request.signal,
    );
    if (!request.current(head)) return;
    if (head.error?.message) { setError(head.error.message); setLoading(false); return; }
    const domainCode = attributeText(head.data?.deal?.attributes?.DEAL_COLLATERAL_TYPE).trim();
    if (!domainCode) { setNoType(true); setPool(null); setLoading(false); return; }
    setNoType(false);
    const body = await graphqlQuery<{
      attributeRegister: AttrRow[];
      entities: { edges: Array<{ node: { id: string; entityCode: string; entityName: string; attributes: Record<string, unknown>; childRelationships: Array<{ childEntityId: string; relationshipCode: string }> } }> };
    }>(RECORDS, { domainCode, ...dates }, 'network-only', request.signal);
    if (!request.current(body)) return;
    if (body.error?.message) { setError(body.error.message); setLoading(false); return; }
    const attrs: CollateralAttr[] = (body.data?.attributeRegister || [])
      .filter((row) => row.isVisible)
      .map((row) => ({
        code: row.attributeCode,
        name: row.attributeName,
        dataType: row.dataType,
        description: row.description,
        section: row.displaySection,
        group: row.displayGroup,
        aggregation: row.aggregationType,
        weight: row.weightAttributeCode,
        listValues: row.listValues || [],
      }));
    const records: CollateralRecord[] = (body.data?.entities.edges || [])
      .map((edge) => edge.node)
      .filter((node) => (node.childRelationships || []).some((rel) => rel.childEntityId === dealId))
      .map((node) => ({
        id: node.id,
        code: node.entityCode,
        name: node.entityName,
        values: Object.fromEntries(attrs.map((attr) => [attr.code, attributeText(node.attributes?.[attr.code]).trim()])),
      }));
    setPool({
      domainCode,
      domainName: head.data?.domainTypes.find((type) => type.domainCode === domainCode)?.domainName || domainCode,
      attrs,
      records,
    });
    setLoading(false);
  }, [asOfDate, dealId, knowledgeDate, latest]);

  useEffect(() => { void load(); }, [load]);

  const view = useMemo(() => {
    if (!pool) return null;
    const balance = primaryBalance(pool.attrs);
    const figures = poolFigures(pool.attrs, pool.records);
    const fields = balance ? strataFields(pool.attrs) : [];
    const breakdowns = balance ? fields.map((field) => ({ field, rows: strata(field, balance, pool.records) })) : [];
    return { balance, figures, breakdowns, columns: poolColumns(pool.attrs), sorted: byBalance(pool.records, balance) };
  }, [pool]);

  usePublishTab('collateral', {
    ...COLLATERAL_TAB,
    howToRead: HOW_TO_READ,
    data: loading && !pool ? null : noType ? { note: 'This deal does not name a collateral type, so it has no collateral pool.' } : !pool || !view ? null : {
      collateralType: pool.domainName,
      asOfDate,
      recordCount: pool.records.length,
      balanceField: view.balance?.name ?? null,
      totals: view.figures.filter((f) => f.kind === 'SUM').map((f) => ({ field: f.attr.name, value: f.value })),
      averages: view.figures.filter((f) => f.kind === 'WEIGHTED_AVG').map((f) => ({ field: f.attr.name, value: f.value == null ? null : Number(f.value.toFixed(2)), weightedBy: f.weightName })),
      strata: view.breakdowns.map((b) => ({ field: b.field.name, rows: b.rows.slice(0, 12).map((r) => ({ value: r.value, records: r.count, balance: r.balance, sharePct: Number(r.share.toFixed(1)) })) })),
      records: view.sorted.slice(0, RECORD_CAP).map((record) => ({ name: record.name, ...Object.fromEntries(view.columns.map((c) => [c.name, record.values[c.code] || null])) })),
    },
  });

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
    <DerivationLayer>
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
    </DerivationLayer>
  );
}
