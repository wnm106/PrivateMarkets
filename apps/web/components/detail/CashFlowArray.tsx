'use client';

import { useEffect, useRef, useState } from 'react';
import { excelFormula, excelText, orderFlows, type ArrayFlow } from '@/lib/cash-flow-array';
import { copyText } from '@/lib/clipboard';
import type { AttributeInspectTarget, DerivedInspectTarget } from './AttributeInspect';

/** One dated amount in the array, with the attributes it is read from. */
export interface CashFlowLine extends ArrayFlow {
  source?: AttributeInspectTarget;
  dateSource?: AttributeInspectTarget;
  /** How the amount is worked out, when no record holds it. */
  how?: () => DerivedInspectTarget;
}

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A value that opens something: its sources, or how it is worked out. */
function Opens({ text, title, open }: { text: string; title: string; open: () => void }) {
  return (
    <button
      type="button"
      className="derived-inspect-link"
      title={title}
      onClick={open}
      onContextMenu={(event) => { event.preventDefault(); open(); }}
    >
      {text}
    </button>
  );
}

/** Every cash flow an IRR or multiple is solved from, in date order, ready to paste into Excel. */
export function CashFlowArray({ flows, solve = 'XIRR', onOpen, onOpenDerived }: {
  flows: CashFlowLine[];
  /** The figure the flows are solved for: which Excel formula to show. */
  solve?: 'XIRR' | 'MOIC';
  onOpen: (target: AttributeInspectTarget) => void;
  onOpenDerived: (derivation: DerivedInspectTarget) => void;
}) {
  const sources = (text: string, source?: AttributeInspectTarget) => (source
    ? <Opens text={text} title={`${source.attributeName}: open its sources`} open={() => onOpen({ ...source, value: text })} />
    : text);
  const amount = (flow: CashFlowLine, text: string) => {
    const how = flow.how;
    if (!flow.source && how) return <Opens text={text} title={`${flow.label}: see how it is worked out`} open={() => onOpenDerived(how())} />;
    return sources(text, flow.source);
  };
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current != null) window.clearTimeout(timer.current);
  }, []);

  const ordered = orderFlows(flows);
  const places = ordered.some((flow) => !Number.isInteger(flow.amount)) ? 2 : 0;
  const money = (amount: number) => amount.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places });

  const copy = async () => {
    const done = await copyText(excelText(flows));
    setCopied(done ? 'ok' : 'failed');
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 2500);
  };

  return (
    <div className="derived-flows">
      <div className="derived-flows-head">
        <strong>{ordered.length.toLocaleString()} cash flows</strong>
        <button type="button" className="btn btn-sm" onClick={() => void copy()}>
          {copied === 'ok' ? 'Copied' : 'Copy for Excel'}
        </button>
      </div>
      <p className="derived-inspect-note" role="status">
        {copied === 'failed'
          ? 'Could not copy. Your browser blocked the clipboard.'
          : <>Paste into cell A1, then <code>{excelFormula(ordered.length, solve)}</code></>}
      </p>
      <table className="derived-flows-rows">
        <thead>
          <tr><th>Date</th><th>Cash flow</th><th>Amount ($)</th></tr>
        </thead>
        <tbody>
          {ordered.map((flow, i) => (
            <tr key={i}>
              <td>{sources(day(flow.date), flow.dateSource)}</td>
              <td>{flow.label}{flow.sub ? <small>{flow.sub}</small> : null}</td>
              <td>{amount(flow, money(flow.amount))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
