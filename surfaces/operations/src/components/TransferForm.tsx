'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { proposeTransfer, transferCheck, type TransferDraft } from '../lib/transfers';
import type { Ctx } from '../lib/view';
import { fmtUsd, label } from '../lib/format';

/**
 * Propose an equity transfer between affiliated fund entities. It is checked before it can be
 * saved: an affiliation between the two must allow the kind, and the sending entity must stay
 * above its buffer through the 13 weeks. It is saved as a proposed FUND_TRANSFER; the bank
 * instruction is tracked on Payments when it is made.
 */
/** What the form opens with: blank, or a suggestion from the forecast. */
export interface TransferSeed { fromId?: string | null; toId?: string | null; kind?: string | null; amount?: number; date?: string; reason?: string; affiliationId?: string | null }

export function TransferForm({ ctx, draft, onClose, onSaved }: { ctx: Ctx; draft: TransferSeed; onClose: () => void; onSaved: () => void }) {
  const host = useSurfaceHost();
  const [form, setForm] = useState<TransferDraft>({
    fromId: draft.fromId ?? '', toId: draft.toId ?? '', kind: (draft.kind as TransferDraft['kind']) ?? 'CONTRIBUTION',
    amount: draft.amount ?? 0, date: draft.date ?? ctx.asOf, reason: draft.reason ?? '', affiliationId: draft.affiliationId ?? null,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = useMemo(() => {
    const ids = new Set<string>();
    for (const a of ctx.book.affiliations) { ids.add(a.upperId); ids.add(a.lowerId); }
    return ctx.book.funds.filter((f) => ids.has(f.id));
  }, [ctx]);
  const check = useMemo(() => transferCheck(ctx, form), [ctx, form]);
  const set = <K extends keyof TransferDraft>(key: K, value: TransferDraft[K]) => setForm((f) => ({ ...f, [key]: value }));

  if (!linked.length) {
    return (
      <div className="x-form" role="dialog" aria-label="New transfer">
        <p>No fund entities are affiliated yet. Add a Fund Affiliation record linking the two entities, and say which transfers it allows.</p>
        <button className="btn btn-sm" onClick={onClose}>Close</button>
      </div>
    );
  }
  return (
    <form className="x-form" role="dialog" aria-label="New transfer" onSubmit={async (event) => {
      event.preventDefault();
      if (!check.ok) return;
      setSaving(true); setError(null);
      const failed = await proposeTransfer(host, ctx, { ...form, affiliationId: check.affiliation?.id ?? null });
      setSaving(false);
      if (failed) setError(failed); else onSaved();
    }}>
      <h3 className="x-sechead"><span>New transfer</span></h3>
      <div className="x-formgrid">
        <label>Kind
          <select value={form.kind} onChange={(e) => set('kind', e.target.value as TransferDraft['kind'])}>
            {(['CONTRIBUTION', 'DISTRIBUTION', 'RETURN_OF_CAPITAL'] as const).map((k) => <option key={k} value={k}>{label(k)}</option>)}
          </select>
        </label>
        <label>From
          <select value={form.fromId} onChange={(e) => set('fromId', e.target.value)}>
            <option value="">Choose…</option>
            {linked.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <label>To
          <select value={form.toId} onChange={(e) => set('toId', e.target.value)}>
            <option value="">Choose…</option>
            {linked.filter((f) => f.id !== form.fromId).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <label>Amount
          <input type="number" min={0} step={100000} value={form.amount || ''} onChange={(e) => set('amount', Number(e.target.value) || 0)} className="x-money" />
        </label>
        <label>Value date
          <input type="date" value={form.date} onChange={(e) => set('date', e.target.value)} />
        </label>
        <label className="x-wide">Reason
          <input type="text" value={form.reason} onChange={(e) => set('reason', e.target.value)} placeholder="What the cash is for" />
        </label>
      </div>
      <ul className="x-checks">
        {check.items.map((c) => <li key={c.label} className={c.ok ? 'x-up' : 'x-dn'}>{c.ok ? '✓' : '✕'} {c.label}{c.note ? `: ${c.note}` : ''}</li>)}
      </ul>
      {check.afterLowest != null && <p className="x-note">After it, {ctx.fundName(form.fromId)}&rsquo;s lowest projected cash is {fmtUsd(check.afterLowest)} against a buffer of {fmtUsd(check.buffer)}.</p>}
      {error && <p className="x-error" role="alert">{error}</p>}
      <div className="x-acts">
        <button type="submit" className="btn btn-sm btn-primary" disabled={!check.ok || saving}>{saving ? 'Saving…' : 'Propose transfer'}</button>
        <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}
