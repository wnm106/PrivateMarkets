'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { graphqlMutation, UPDATE_ENTITY_MUTATION } from '@/lib/graphql';
import { pageRun } from '@/lib/deal-tabs/page-run';
import { domainHref } from '@/lib/domain-routes';
import { attrBind, InspectValue } from '@/components/detail/InspectValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { closingFigures, closingTab, loadClosing, CLOSING_TAB, CONDITION_STATUS, DOCUMENT_STATUS, FUNDING_STATUS, LINK_TAB, OWNER, WORKSTREAM, daysBetween, formatDay, millions, named, plain, settled, type Condition, type DocumentRow, type FlowRow } from '@/lib/deal-tabs/closing';

export { LINK_TAB };

export { CLOSING_TAB };

export function DealClosing({
  dealId,
  closeDate,
  onOpenTab,
}: {
  dealId: string;
  closeDate?: string | null;
  onOpenTab: (tab: 'capital' | 'compliance') => void;
}) {
  const { asOfDate } = useSurfaceDates();
  const { knowledgeDate } = useSurfaceDates();
  const [conditions, setConditions] = useState<Condition[]>([]);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [flows, setFlows] = useState<FlowRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const latest = useLatestRequest();
  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    const result = await loadClosing(pageRun(request.signal), { dealId, asOfDate, knowledgeDate });
    if (!request.current(result) || 'aborted' in result) return;
    if ('error' in result) {
      setError(result.error);
      setLoading(false);
      return;
    }
    setConditions(result.value.conditions);
    setDocuments(result.value.documents);
    setFlows(result.value.flows);
    setLoading(false);
  }, [latest, asOfDate, dealId, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  const saveStatus = async (condition: Condition, status: string) => {
    const previous = condition.status;
    setConditions((rows) => rows.map((row) => (row.id === condition.id ? { ...row, status } : row)));
    setSavingId(condition.id);
    const result = await graphqlMutation<{ updateEntity: { errors: Array<{ message: string }> } }>(UPDATE_ENTITY_MUTATION, {
      input: { id: condition.id, attributes: { CONDITION_STATUS: status }, asOfDate },
    });
    const message = result.error?.message || result.data?.updateEntity.errors?.[0]?.message;
    setSavingId(null);
    if (message) {
      setConditions((rows) => rows.map((row) => (row.id === condition.id ? { ...row, status: previous } : row)));
      setError(message);
    }
  };

  const groups = useMemo(() => {
    const order = ['LEGAL', 'DILIGENCE', 'COMPLIANCE', 'AGENT'];
    const seen = new Map<string, Condition[]>();
    conditions.forEach((row) => {
      const list = seen.get(row.workstream) || [];
      list.push(row);
      seen.set(row.workstream, list);
    });
    return [...seen.keys()]
      .sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
      .map((key) => ({ key, title: WORKSTREAM[key] || key, rows: seen.get(key) || [] }));
  }, [conditions]);

  const figures = useMemo(() => closingFigures({ conditions, flows, closeDate, asOfDate }), [conditions, flows, closeDate, asOfDate]);
  const { complete, overdue, blocked, onTrack, funded, flowStatus, awayLabel } = figures;

  usePublishTab('closing', useMemo(() => closingTab({ conditions, documents, flows, closeDate, figures }), [conditions, documents, flows, closeDate, figures]));

  const conditionRows = (pick: (row: (typeof conditions)[number]) => boolean) => conditions.filter(pick).slice(0, 12).map((row) => ({
    label: row.title,
    sub: row.due ? `Due ${formatDay(row.due)}` : undefined,
    value: named(row.status, CONDITION_STATUS),
    bind: attrBind(row.id, 'CLOSING_CONDITION', 'CONDITION_STATUS', 'Status', row.title),
  }));
  const countHow = (title: string, value: string, formula: string, pick: (row: (typeof conditions)[number]) => boolean): Derivation => ({
    title, value, formula, rows: conditionRows(pick), more: Math.max(0, conditions.filter(pick).length - 12),
  });
  const fundingHow = (title: string, value: string, formula: string, pick: (row: (typeof flows)[number]) => number): Derivation => ({
    title, value, formula, rows: flows.map((row) => ({ label: row.fundName, value: plain(pick(row)) })),
  });

  return (
    <div className="da">
      <section className="da-sec">
        <div className="da-sechead">
          <h2>Closing</h2>
          {!loading && conditions.length > 0 && (
            <span className={onTrack ? 'da-st ok' : blocked ? 'da-st breach' : 'da-st near'}>
              {onTrack ? 'On track' : blocked ? 'Blocked' : 'Overdue'}
            </span>
          )}
        </div>
        <div className="da-ribbon" style={{ marginTop: 12 }}>
          <div className="da-facts five">
            <div className="da-fact">
              <span>Target close</span>
              <strong><InspectValue bind={attrBind(dealId, 'DEAL', 'DEAL_TARGET_CLOSE_DATE', 'Target Close Date')} value={closeDate}>{closeDate ? formatDay(closeDate) : '—'}</InspectValue></strong>
              <small>{awayLabel}</small>
            </div>
            <div className="da-fact">
              <span>Conditions complete</span>
              <strong><Derived name="Conditions complete" how={() => countHow('Conditions complete', `${complete} of ${conditions.length}`, 'Closing conditions satisfied or waived, out of every condition on the deal.', (row) => settled(row.status))}>{complete} of {conditions.length}</Derived></strong>
              <small>{conditions.length ? <Derived name="Share complete" how={() => countHow('Share complete', `${Math.round(complete / conditions.length * 100)}%`, `${complete} of ${conditions.length} conditions are satisfied or waived.`, (row) => settled(row.status))}>{`${Math.round(complete / conditions.length * 100)}%`}</Derived> : '—'}</small>
            </div>
            <div className="da-fact">
              <span>Overdue</span>
              <strong><Derived name="Overdue" how={() => countHow('Overdue', String(overdue), `Open conditions whose due date is before ${formatDay(asOfDate)}.`, (row) => Boolean(row.due) && !settled(row.status) && daysBetween(asOfDate, row.due as string) > 0)}>{overdue}</Derived></strong>
              <small>{overdue ? 'Past due' : 'None'}</small>
            </div>
            <div className="da-fact">
              <span>Blocked</span>
              <strong><Derived name="Blocked" how={() => countHow('Blocked', String(blocked), 'Conditions marked blocked.', (row) => row.status === 'BLOCKED')}>{blocked}</Derived></strong>
              <small>{blocked ? 'Needs a decision' : 'None'}</small>
            </div>
            <div className="da-fact">
              <span>Funds flow</span>
              <strong><Derived name="Funded at close" how={() => fundingHow('Funded at close', millions(funded), 'Cash, leverage line and capital call planned for each fund, added up.', (row) => row.cash + row.line + row.call)}>{millions(funded)}</Derived></strong>
              <small>{flowStatus ? FUNDING_STATUS[flowStatus] || flowStatus : '—'}</small>
            </div>
          </div>
        </div>
      </section>

      {error && <div className="xp-error">{error}</div>}
      {loading && <div className="xp-empty">Loading closing…</div>}
      {!loading && conditions.length === 0 && <div className="xp-empty">No closing checklist for this deal.</div>}

      {conditions.length > 0 && (
        <div className="da-gridwrap">
          <table className="da-grid">
            <thead>
              <tr>
                <th>Condition</th>
                <th>Owner</th>
                <th>Due</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <Group
                  key={group.key}
                  title={group.title}
                  rows={group.rows}
                  savingId={savingId}
                  onOpenTab={onOpenTab}
                  onStatus={saveStatus}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {documents.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Documents</h2></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Parties</th>
                  <th>Version</th>
                  <th>Signatures</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {documents.map((row) => {
                  const width = row.required ? Math.min(100, row.received / row.required * 100) : 0;
                  return (
                    <tr key={row.id}>
                      <td><Link href={`${domainHref('DEAL_DOCUMENT')}/${row.id}`}>{row.title}</Link></td>
                      <td><InspectValue bind={attrBind(row.id, 'DEAL_DOCUMENT', 'DOC_PARTIES', 'Parties', row.title)} value={row.parties}>{row.parties}</InspectValue></td>
                      <td><InspectValue bind={attrBind(row.id, 'DEAL_DOCUMENT', 'DOC_VERSION', 'Version', row.title)} value={row.version}>{row.version}</InspectValue></td>
                      <td>
                        <span className="da-bar" style={{ width: 72, display: 'inline-block', verticalAlign: 'middle', marginRight: 8 }}>
                          <i style={{ width: `${width}%` }} />
                        </span>
                        <InspectValue bind={attrBind(row.id, 'DEAL_DOCUMENT', 'DOC_SIGNATURES_RECEIVED', 'Signatures Received', row.title)} value={row.received}>{row.received}</InspectValue> of <InspectValue bind={attrBind(row.id, 'DEAL_DOCUMENT', 'DOC_SIGNATURES_REQUIRED', 'Signatures Required', row.title)} value={row.required}>{row.required}</InspectValue>
                      </td>
                      <td><InspectValue bind={attrBind(row.id, 'DEAL_DOCUMENT', 'DOC_STATUS', 'Status', row.title)} value={row.status}>{named(row.status, DOCUMENT_STATUS)}</InspectValue></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {flows.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Funds flow</h2></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead>
                <tr>
                  <th>Portfolio</th>
                  <th className="num">Funded at close</th>
                  <th className="num">Cash</th>
                  <th className="num">Leverage line</th>
                  <th className="num">Capital call</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {flows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      {row.fundId
                        ? <Link href={`${domainHref('FUND')}/${row.fundId}`}>{row.fundName}</Link>
                        : row.fundName}
                    </td>
                    <td className="num"><Derived name={`${row.fundName} funded`} how={() => ({
                      title: `${row.fundName}, funded at close`, value: plain(row.cash + row.line + row.call), formula: 'Cash, leverage line and capital call, added up.',
                      rows: [
                        { label: 'Cash', value: plain(row.cash), bind: attrBind(row.id, 'DEAL_FUNDING_PLAN', 'FUNDING_CASH_AMOUNT', 'Cash', row.fundName) },
                        { label: 'Leverage line', value: plain(row.line), bind: attrBind(row.id, 'DEAL_FUNDING_PLAN', 'FUNDING_LINE_AMOUNT', 'Leverage Line', row.fundName) },
                        { label: 'Capital call', value: plain(row.call), bind: attrBind(row.id, 'DEAL_FUNDING_PLAN', 'FUNDING_CALL_AMOUNT', 'Capital Call', row.fundName) },
                      ],
                    })}>{plain(row.cash + row.line + row.call)}</Derived></td>
                    <td className="num"><InspectValue bind={attrBind(row.id, 'DEAL_FUNDING_PLAN', 'FUNDING_CASH_AMOUNT', 'Cash', row.fundName)} value={row.cash}>{plain(row.cash)}</InspectValue></td>
                    <td className="num"><InspectValue bind={attrBind(row.id, 'DEAL_FUNDING_PLAN', 'FUNDING_LINE_AMOUNT', 'Leverage Line', row.fundName)} value={row.line}>{plain(row.line)}</InspectValue></td>
                    <td className="num"><InspectValue bind={attrBind(row.id, 'DEAL_FUNDING_PLAN', 'FUNDING_CALL_AMOUNT', 'Capital Call', row.fundName)} value={row.call}>{plain(row.call)}</InspectValue></td>
                    <td><InspectValue bind={attrBind(row.id, 'DEAL_FUNDING_PLAN', 'FUNDING_STATUS', 'Funding Status', row.fundName)} value={row.status}>{named(row.status, FUNDING_STATUS)}</InspectValue></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="num"><Derived name="Funded at close" how={() => fundingHow('Funded at close', plain(funded), "Every fund's funding at close, added up.", (row) => row.cash + row.line + row.call)}>{plain(funded)}</Derived></td>
                  <td className="num"><Derived name="Cash" how={() => fundingHow('Cash', plain(flows.reduce((sum, row) => sum + row.cash, 0)), "Every fund's cash, added up.", (row) => row.cash)}>{plain(flows.reduce((sum, row) => sum + row.cash, 0))}</Derived></td>
                  <td className="num"><Derived name="Leverage line" how={() => fundingHow('Leverage line', plain(flows.reduce((sum, row) => sum + row.line, 0)), "Every fund's leverage line draw, added up.", (row) => row.line)}>{plain(flows.reduce((sum, row) => sum + row.line, 0))}</Derived></td>
                  <td className="num"><Derived name="Capital call" how={() => fundingHow('Capital call', plain(flows.reduce((sum, row) => sum + row.call, 0)), "Every fund's capital call, added up.", (row) => row.call)}>{plain(flows.reduce((sum, row) => sum + row.call, 0))}</Derived></td>
                  <td>{closeDate ? `Wire date ${formatDay(closeDate)}` : ''}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function Group({
  title,
  rows,
  savingId,
  onOpenTab,
  onStatus,
}: {
  title: string;
  rows: Condition[];
  savingId: string | null;
  onOpenTab: (tab: 'capital' | 'compliance') => void;
  onStatus: (row: Condition, status: string) => void;
}) {
  return (
    <>
      <tr className="par">
        <td colSpan={4}><b>{title}</b></td>
      </tr>
      {rows.map((row) => (
        <tr key={row.id}>
          <td>
            <Link href={`${domainHref('CLOSING_CONDITION')}/${row.id}`}>{row.title}</Link>
            {row.link && LINK_TAB[row.link] && <small>Linked to {LINK_TAB[row.link]}</small>}
          </td>
          <td><InspectValue bind={attrBind(row.id, 'CLOSING_CONDITION', 'CONDITION_OWNER', 'Owner', row.title)} value={row.owner}>{named(row.owner, OWNER)}</InspectValue></td>
          <td><InspectValue bind={attrBind(row.id, 'CLOSING_CONDITION', 'CONDITION_DUE_DATE', 'Due Date', row.title)} value={row.due}>{row.due ? formatDay(row.due) : '—'}</InspectValue></td>
          <td>
            {row.link ? (
              <span>
                {named(row.status, CONDITION_STATUS)}
                {row.link === 'FUNDING' ? (
                  <button type="button" className="btn btn-sm" disabled title="Not built yet" style={{ marginLeft: 8 }}>Funding</button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ marginLeft: 8 }}
                    onClick={() => onOpenTab(row.link === 'CAPITAL' ? 'capital' : 'compliance')}
                  >
                    {LINK_TAB[row.link]}
                  </button>
                )}
              </span>
            ) : (
              <select
                className="field-edit"
                aria-label={`Status for ${row.title}`}
                value={row.status}
                disabled={savingId === row.id}
                onChange={(event) => onStatus(row, event.target.value)}
              >
                {Object.entries(CONDITION_STATUS).map(([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </select>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}
