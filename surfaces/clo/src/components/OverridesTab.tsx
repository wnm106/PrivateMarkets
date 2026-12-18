'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Vehicle } from '../lib/data';
import { ATTR } from '../lib/data';
import type { OverridesData } from '../lib/overrides';
import { issuerChoices, overrideRows, type OverrideRow } from '../lib/overrides-view';
import { countHow } from '../lib/how';
import { fmtDay, fmtUsd } from '../lib/format';
import { recordPath } from '../lib/binds';
import { BoundOr, Derived, Empty, ErrorPanel, Loading, RecordLink } from './common';

/** How one override is read: the record and attribute, the global value it replaces, the CLO's value, why, who and from when. */
function overrideHow(v: Vehicle, o: OverrideRow, title: string, value: string) {
  return countHow(`${v.name} · ${o.entityName || 'Issuer'} · ${o.attributeName}${title ? ` · ${title}` : ''}`, value,
    `The global value of ${o.attributeName} is what the data sources say, and every other CLO reads it. This CLO’s manager has set their own, from ${fmtDay(o.validFrom)}${o.validTo ? ` to ${fmtDay(o.validTo)}` : ''}. The compliance engine reads it in place of the global value for this CLO only, so its tests, pro forma and reports all use it.`,
    [
      { label: 'Global value', value: o.globalValue ?? '—', bind: { entityId: o.entityId, entityName: o.entityName ?? undefined, domainCode: 'ISSUER', code: o.attributeCode, name: o.attributeName } },
      { label: 'This CLO reads', value: o.valueLabel },
      { label: 'Reason', value: o.reason },
      { label: 'Set by', value: o.by || '—', sub: `known from ${fmtDay(o.since)}` },
      { label: 'Holdings it moves', value: `${o.holdings.length} · ${fmtUsd(o.par)}` },
    ]);
}

function Form({ v, data, asOf, onSet }: { v: Vehicle; data: OverridesData; asOf: string; onSet: (a: { entityId: string; attributeCode: string; value: string; reason: string; validFrom: string }) => Promise<string | null> }) {
  const issuers = useMemo(() => issuerChoices(v), [v]);
  const [issuerId, setIssuerId] = useState('');
  const [attributeCode, setAttributeCode] = useState(data.attributes[0]?.code ?? '');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [from, setFrom] = useState(asOf);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setFrom(asOf), [asOf]);
  const attribute = data.attributes.find((a) => a.code === attributeCode);
  const valid = Boolean(issuerId && attribute && value.trim() && reason.trim() && /^\d{4}-\d{2}-\d{2}$/.test(from));
  const issuer = issuers.find((i) => i.issuerId === issuerId);
  const submit = async () => {
    setBusy(true); setProblem(null);
    const error = await onSet({ entityId: issuerId, attributeCode, value: value.trim(), reason: reason.trim(), validFrom: from });
    setBusy(false);
    if (error) setProblem(error); else { setValue(''); setReason(''); setIssuerId(''); }
  };
  return (
    <div className="x-ovform">
      <label><span>Issuer</span>
        <select value={issuerId} aria-label="Issuer to override" onChange={(e) => setIssuerId(e.target.value)}>
          <option value="">Choose an issuer this CLO holds</option>
          {issuers.map((i) => <option key={i.issuerId} value={i.issuerId}>{i.issuer} · {fmtUsd(i.par)}{i.industry ? ` · ${i.industry}` : ''}{i.overridden ? ' (overridden)' : ''}</option>)}
        </select>
      </label>
      <label><span>Attribute</span>
        <select value={attributeCode} aria-label="Attribute to override" onChange={(e) => { setAttributeCode(e.target.value); setValue(''); }}>
          {data.attributes.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
        </select>
      </label>
      <label><span>This CLO reads</span>
        {attribute && attribute.options.length > 0 ? (
          <select value={value} aria-label="Value for this CLO" onChange={(e) => setValue(e.target.value)}>
            <option value="">Choose a value</option>
            {attribute.options.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
          </select>
        ) : <input value={value} aria-label="Value for this CLO" onChange={(e) => setValue(e.target.value)} />}
      </label>
      <label><span>From</span><input type="date" value={from} aria-label="Override starts" onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="x-ovwide"><span>Reason</span><input value={reason} aria-label="Reason for the override" placeholder="Why this CLO classes it differently" onChange={(e) => setReason(e.target.value)} /></label>
      <button className="btn btn-sm" disabled={!valid || busy} onClick={() => void submit()}>{busy ? 'Saving…' : 'Set override'}</button>
      {issuer && attribute?.code === ATTR.industry && issuer.industry && <small className="x-note">{issuer.issuer} reads {issuer.industry} now.</small>}
      {problem && <p className="x-error" role="alert">{problem}</p>}
    </div>
  );
}

/**
 * Overrides: values the manager has set in place of the global ones, for this CLO only. The compliance engine
 * reads them in the database where it reads the global value, so the tests, pro forma and reports agree; the list
 * and the changes are the platform's (`cloOverrides`, `cloSetOverride`, `cloClearOverride`).
 */
export function OverridesTab({ v, asOf, data, loading, error, onRetry, onSet, onClear }: {
  v: Vehicle; asOf: string; data: OverridesData | null; loading: boolean; error: string | null; onRetry: () => void;
  onSet: (a: { entityId: string; attributeCode: string; value: string; reason: string; validFrom: string }) => Promise<string | null>;
  onClear: (o: OverrideRow) => Promise<string | null>;
}) {
  const rows = useMemo(() => overrideRows(v, data), [v, data]);
  const [problem, setProblem] = useState<string | null>(null);
  if (!data && loading) return <Loading text="Reading the overrides…" />;
  if (!data) return <ErrorPanel message={`Could not read the overrides: ${error ?? 'nothing came back'}`} onRetry={onRetry} />;
  const end = async (o: OverrideRow) => {
    if (!window.confirm(`End the override of ${o.entityName || 'this issuer'} from ${fmtDay(asOf)}? ${v.name} reads the global value from then; earlier dates keep it.`)) return;
    setProblem(await onClear(o));
  };
  return (
    <>
      <div className="x-section x-band">
        <h2>Overrides in force</h2>
        <p>
          Where this CLO’s manager classes something differently from the global record, their value is what this CLO’s tests, pro forma and reports read. Other CLOs keep reading the global value.
          {data.attributes.length === 0 && ' No attribute is open to override yet.'}
        </p>
        {error && <ErrorPanel message={`Could not refresh the overrides: ${error}`} onRetry={onRetry} />}
        {problem && <p className="x-error" role="alert">{problem}</p>}
        {rows.length === 0 ? (
          <Empty>No overrides on {v.name}: every value it reads is the global one.</Empty>
        ) : (
          <div className="x-frame">
            <table className="da-grid x-table">
              <thead><tr><th className="x-name">Issuer</th><th>Attribute</th><th>Global value</th><th>This CLO reads</th><th className="num">Par moved</th><th>From</th><th>Reason</th><th>Set by</th><th /></tr></thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id}>
                    <td className="x-name">{o.entityName ? <RecordLink path={recordPath.issuer(o.entityId)}>{o.entityName}</RecordLink> : <span className="x-nil">—</span>}</td>
                    <td>{o.attributeName}</td>
                    <td><BoundOr bind={{ entityId: o.entityId, entityName: o.entityName ?? undefined, domainCode: 'ISSUER', code: o.attributeCode, name: o.attributeName }} value={o.globalValue} shown={o.globalValue || ''} /></td>
                    <td><Derived name={`${o.entityName} override`} how={() => overrideHow(v, o, 'This CLO reads', o.valueLabel)}><b>{o.valueLabel}</b></Derived></td>
                    <td className="num"><Derived name={`${o.entityName} par moved`} how={() => overrideHow(v, o, 'Par moved', fmtUsd(o.par))}>{fmtUsd(o.par)}</Derived></td>
                    <td><Derived name={`${o.entityName} override from`} how={() => overrideHow(v, o, 'From', fmtDay(o.validFrom))}>{fmtDay(o.validFrom)}{o.validTo ? ` to ${fmtDay(o.validTo)}` : ''}</Derived></td>
                    <td className="x-wrap"><Derived name={`${o.entityName} override reason`} how={() => overrideHow(v, o, 'Reason', o.reason)}>{o.reason}</Derived></td>
                    <td><Derived name={`${o.entityName} override set by`} how={() => overrideHow(v, o, 'Set by', o.by || '—')}>{o.by || '—'}</Derived></td>
                    <td><button className="btn btn-sm" onClick={() => void end(o)} title={`End this override from ${fmtDay(asOf)}`}>End</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data.attributes.length > 0 && (
        <div className="x-section x-band">
          <h2>Set an override</h2>
          <p>Choose an issuer this CLO holds and the value this CLO should read, with the reason. It applies from the date given, to this CLO only, and is kept as known: an earlier As Of or Knowledge date reads what stood then.</p>
          <Form v={v} data={data} asOf={asOf} onSet={onSet} />
        </div>
      )}
    </>
  );
}
