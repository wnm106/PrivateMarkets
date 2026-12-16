'use client';

import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import type { AssetClass, DcfRow, DebtAssumptions, DebtValuation, FundAssumptions, FundValuation, SavedMark, SecurityBook, SpreadFrom, TaYear, Valuation, ValuationInputs } from '../lib/data';
import { recordPath, type Derivation } from '../lib/binds';
import { priceHow } from '../lib/how';
import {
  baseHow, dcfPriceHow, dcfRowHow, differenceHow, durationHow, endIrrHow, endMultipleHow, fundDifferenceHow, heldValueHow, lapsedHow, lifeHow, lossHow,
  navStartHow, premiumHow, projectedHow, repaymentHow, sensitivityHow, spreadHow, SPREAD_LABEL, taSensitivityHow, taTotalHow, taValueHow, taYearHow, totalHow, usedSpreadHow, vintageHow, yieldHow,
} from '../lib/valuation-how';
import { fmtDay, fmtMoney, fmtNum, fmtPct, fmtPrice, fmtRate, fmtUsd, fmtX } from '../lib/format';
import { Derived, DerivedOr, ErrorPanel, Loading, RecordLink, toPanel } from './common';
import { Col, Section, Seg, Tile, Tiles } from './ui';
import { BarChart } from './charts';

const gridHeight = (rows: number, row = 40) => `${Math.min(520, 104 + Math.max(rows, 1) * row)}px`;
const bp = (v: number | null | undefined) => (v == null ? '—' : `${fmtNum(v, 1)} bp`);
const pts = (v: number | null | undefined) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`);
const num = (raw: string): number | null => { const t = raw.trim().replace(/[,%$]/g, ''); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };
const text = (v: number | null | undefined) => (v == null ? '' : String(v));

/**
 * One input of the model. Right-click opens where its value comes from, unless it is being typed in.
 */
function Field({ label, how, width, children }: { label: string; how: () => Derivation; width?: number; children: ReactNode }) {
  const host = useSurfaceHost();
  const open = (event: MouseEvent) => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active && (event.currentTarget as HTMLElement).contains(active) && active.tagName === 'INPUT') return;
    event.preventDefault();
    host.inspectDerived(toPanel(how(), host));
  };
  return (
    <label className="x-field x-derived" data-derived={label} title={`${label}: right-click to see where it comes from`} onContextMenu={open} style={width ? { ['--x-w' as string]: `${width}px` } : undefined}>
      <span>{label}</span>
      {children}
    </label>
  );
}

const inputHow = (name: string, shown: string, from: string): Derivation => ({ title: name, value: shown, formula: from, rows: [] });

export function ValuationTab({ book, assetClass, valuation, inputs, loading, error, onRun, save }: {
  book: SecurityBook;
  assetClass: AssetClass;
  valuation: Valuation | null;
  inputs: ValuationInputs | null;
  loading: boolean;
  error: string | null;
  onRun: (inputs: ValuationInputs | null) => void;
  save: SaveProps;
}) {
  const busy = loading && !valuation;
  return (
    <div className="x-panel">
      {error && <ErrorPanel message={`Could not run the valuation: ${error}`} onRetry={() => onRun(inputs)} />}
      {busy ? <Loading text={assetClass === 'FUND' ? 'Projecting calls, distributions and NAV…' : 'Projecting the cash flows and discounting them…'} /> : null}
      {valuation && valuation.model === 'DCF' && <DebtValuationView book={book} v={valuation as DebtValuation} loading={loading} onRun={onRun} save={save} />}
      {valuation && valuation.model === 'TAKAHASHI_ALEXANDER' && <FundValuationView book={book} f={valuation as FundValuation} loading={loading} onRun={onRun} save={save} />}
      {valuation && valuation.model === 'NONE' && <p className="x-note">{valuation.reason}</p>}
    </div>
  );
}

/** Saving the valuation shown as a mark: the state the surface keeps, and the call. */
export interface SaveProps { saving: boolean; result: SavedMark | null; onSave: () => void }

function RunBar({ loading, onRun, onReset, note, canSave, save, onAskSave }: { loading: boolean; onRun: () => void; onReset: () => void; note: string; canSave: boolean; save: SaveProps; onAskSave: () => void }) {
  return (
    <div className="x-runbar">
      <button type="button" className="btn btn-sm btn-primary" onClick={onRun} disabled={loading}>{loading ? 'Running…' : 'Run valuation'}</button>
      <button type="button" className="btn btn-sm" onClick={onReset} disabled={loading}>Reset inputs</button>
      <button type="button" className="btn btn-sm" onClick={onAskSave} disabled={loading || save.saving || !canSave} title="Write this valuation on the security and its positions as the Valuation Model source">Save as mark</button>
      <span className="x-note">{note}</span>
    </div>
  );
}

/**
 * The step between Save as mark and the write: what will be written and where, then what was. In the
 * panel, under the run bar; never a popup. `figure` is the model's value, bound to how it is worked out.
 */
function SaveMark({ asking, onCancel, save, what, figure, positions, asOf, onSecurity }: {
  asking: boolean; onCancel: () => void; save: SaveProps; what: string; figure: ReactNode; positions: number; asOf: string; onSecurity: boolean;
}) {
  const where = `${onSecurity ? 'the security and ' : ''}${positions} ${positions === 1 ? 'position' : 'positions'}`;
  const r = save.result;
  if (asking) return (
    <div className="x-save" role="group" aria-label="Save as mark">
      <p>
        Saves {what} {figure} on {where} as the <b>Valuation Model</b> source, dated {fmtDay(asOf)}.
        {' '}Nothing another source sent is changed. The source preference decides which source's value shows as the mark; pin Valuation Model on a record to have it win there.
      </p>
      <div className="x-save-actions">
        <button type="button" className="btn btn-sm btn-primary" onClick={() => { onCancel(); save.onSave(); }} disabled={save.saving}>Confirm save</button>
        <button type="button" className="btn btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
  if (save.saving) return <div className="x-save"><p>Saving…</p></div>;
  if (!r) return null;
  if (!r.ok) return <div className="x-save x-save-bad" role="alert"><p>Not saved: {r.reason}</p></div>;
  const onPositions = new Set(r.writes.filter((w) => w.domain === 'POSITION').map((w) => w.entityId)).size;
  return (
    <div className="x-save x-save-ok" role="status">
      <p>
        Saved as {r.source}, dated {fmtDay(r.asOfDate)}: {r.writes.length} {r.writes.length === 1 ? 'value' : 'values'} on {r.writes.some((w) => w.domain === 'SECURITY') ? 'the security and ' : ''}{onPositions} {onPositions === 1 ? 'position' : 'positions'}.
        {' '}Mark and fair value on this page show whichever source the preference picks; right-click either to see the sources.
      </p>
    </div>
  );
}

function Notes({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <ul className="x-assume">
      {list.map((a) => <li key={a}>{a}</li>)}
    </ul>
  );
}

// ======================================================================== loans and bonds

function DebtValuationView({ book, v, loading, onRun, save }: { book: SecurityBook; v: DebtValuation; loading: boolean; onRun: (inputs: ValuationInputs | null) => void; save: SaveProps }) {
  const host = useSurfaceHost();
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState(() => ({
    spreadFrom: v.inputs.spreadFrom, spreadBps: text(v.inputs.spreadBps), moveBps: text(v.inputs.moveBps), baseRatePct: text(v.inputs.baseRatePct),
    defaultRatePct: text(v.inputs.defaultRatePct), recoveryPct: text(v.inputs.recoveryPct), exitDate: v.inputs.exitDate ?? '', lifeYears: text(v.inputs.expectedLifeYears),
  }));
  useEffect(() => {
    setDraft({
      spreadFrom: v.inputs.spreadFrom, spreadBps: text(v.inputs.spreadBps), moveBps: text(v.inputs.moveBps), baseRatePct: text(v.inputs.baseRatePct),
      defaultRatePct: text(v.inputs.defaultRatePct), recoveryPct: text(v.inputs.recoveryPct), exitDate: v.inputs.exitDate ?? '', lifeYears: text(v.inputs.expectedLifeYears),
    });
  }, [v]);
  const run = () => {
    const out: Partial<DebtAssumptions> = { spreadFrom: draft.spreadFrom };
    const set = <K extends keyof DebtAssumptions>(k: K, val: DebtAssumptions[K] | null) => { if (val != null) out[k] = val as DebtAssumptions[K]; };
    set('spreadBps', num(draft.spreadBps));
    set('moveBps', num(draft.moveBps));
    set('baseRatePct', num(draft.baseRatePct));
    set('defaultRatePct', num(draft.defaultRatePct));
    set('recoveryPct', num(draft.recoveryPct));
    set('expectedLifeYears', num(draft.lifeYears));
    if (/^\d{4}-\d{2}-\d{2}$/.test(draft.exitDate)) out.exitDate = draft.exitDate;
    onRun(out);
  };
  const onKey = (event: React.KeyboardEvent) => { if (event.key === 'Enter') run(); };
  const sources: Array<{ key: SpreadFrom; label: string }> = (['CALIBRATED', 'CONTRACTUAL', 'MARK', 'ENTERED'] as const).map((key) => ({ key, label: SPREAD_LABEL[key] }));
  const recoveryOnFile = book.debt?.recoveryPct != null;

  const flowCols = useMemo<SurfaceGridColumn<DcfRow, DcfRow[]>[]>(() => {
    const cell = (k: 'interest' | 'principal' | 'contractual' | 'expected' | 'presentValue', name: string) => (r: DcfRow) => <Derived name={`${name}, ${r.date}`} how={() => dcfRowHow(v, r)}>{fmtNum(r[k], 4)}</Derived>;
    const total = (k: 'interest' | 'principal' | 'contractual' | 'expected' | 'presentValue') => (_t: DcfRow[], rows: readonly DcfRow[]) => <Derived name={`Total ${k}`} how={() => totalHow(v, k)}>{fmtNum(rows.reduce((s, r) => s + r[k], 0), 4)}</Derived>;
    return [
      { id: 'date', header: 'Date', value: (r) => r.date, minWidth: 130, cell: (r) => <Derived name={`Cash flow ${r.date}`} how={() => dcfRowHow(v, r)}>{fmtDay(r.date)}</Derived> },
      { id: 'interest', header: 'Interest', kind: 'number', value: (r) => r.interest, minWidth: 100, cell: cell('interest', 'Interest'), total: total('interest') },
      { id: 'principal', header: 'Principal', kind: 'number', value: (r) => r.principal, minWidth: 100, cell: cell('principal', 'Principal'), total: total('principal') },
      { id: 'survival', header: 'No default', kind: 'number', value: (r) => r.survival, minWidth: 100, cell: (r) => <Derived name={`Chance of no default ${r.date}`} how={() => dcfRowHow(v, r)}>{fmtPct(r.survival * 100, 2)}</Derived> },
      { id: 'expected', header: 'Expected', kind: 'number', value: (r) => r.expected, minWidth: 100, cell: cell('expected', 'Expected'), total: total('expected') },
      { id: 'rate', header: 'Discount rate', kind: 'number', value: (r) => r.ratePct, minWidth: 110, cell: (r) => <Derived name={`Discount rate ${r.date}`} how={() => dcfRowHow(v, r)}>{fmtPct(r.ratePct, 3)}</Derived> },
      { id: 'df', header: 'Factor', kind: 'number', value: (r) => r.discountFactor, minWidth: 90, cell: (r) => <Derived name={`Discount factor ${r.date}`} how={() => dcfRowHow(v, r)}>{fmtNum(r.discountFactor, 5)}</Derived> },
      { id: 'pv', header: 'Present value', kind: 'number', value: (r) => r.presentValue, minWidth: 110, cell: cell('presentValue', 'Present value'), total: total('presentValue') },
    ];
  }, [v]);

  type FundRow = DebtValuation['positions'][number];
  const fundCols = useMemo<SurfaceGridColumn<FundRow>[]>(() => [
    { id: 'fund', header: 'Fund', value: (p) => p.fundName, flex: 2, minWidth: 170, cell: (p) => <RecordLink path={recordPath.position(p.positionId)}>{p.fundName}</RecordLink> },
    { id: 'value', header: 'DCF value', kind: 'number', value: (p) => p.value, minWidth: 110, cell: (p) => <DerivedOr name={`DCF value, ${p.fundName}`} value={p.value} shown={fmtMoney(p.value)} how={() => heldValueHow(v, book)} /> },
    { id: 'fv', header: 'Fair value', kind: 'number', value: (p) => p.fairValue, minWidth: 110, cell: (p) => <DerivedOr name={`Fair value, ${p.fundName}`} value={p.fairValue} shown={fmtMoney(p.fairValue)} how={() => fundDifferenceHow(v, book, p.positionId)} /> },
    { id: 'diff', header: 'Difference', kind: 'number', value: (p) => p.difference, minWidth: 110, cell: (p) => <DerivedOr name={`DCF less fair value, ${p.fundName}`} value={p.difference} shown={fmtMoney(p.difference)} how={() => fundDifferenceHow(v, book, p.positionId)} className={(p.difference ?? 0) < 0 ? 'x-dn' : undefined} /> },
  ], [v, book]);

  type SensRow = DebtValuation['sensitivity'][number];
  const sensCols = useMemo<SurfaceGridColumn<SensRow>[]>(() => [
    { id: 'move', header: 'Spread move', kind: 'number', value: (s) => s.moveBps, minWidth: 110, cell: (s) => <Derived name={`Spread move ${s.moveBps}`} how={() => sensitivityHow(v, s.moveBps)}>{s.moveBps === 0 ? 'As run' : `${s.moveBps > 0 ? '+' : ''}${s.moveBps} bp`}</Derived> },
    { id: 'price', header: 'Per 100', kind: 'number', value: (s) => s.price, minWidth: 90, cell: (s) => <Derived name={`Value at ${s.moveBps} bp`} how={() => sensitivityHow(v, s.moveBps)}>{fmtPrice(s.price)}</Derived> },
    { id: 'held', header: 'Holdings', kind: 'number', value: (s) => s.heldValue, minWidth: 110, cell: (s) => <DerivedOr name={`Holdings at ${s.moveBps} bp`} value={s.heldValue} shown={fmtUsd(s.heldValue)} how={() => sensitivityHow(v, s.moveBps)} /> },
  ], [v]);

  type SpreadRow = { key: SpreadFrom; value: number | null };
  const spreadRows: SpreadRow[] = (['CALIBRATED', 'CONTRACTUAL', 'MARK', 'ENTERED'] as const).map((key) => ({ key, value: key === 'CALIBRATED' ? v.spreads.calibrated : key === 'CONTRACTUAL' ? v.spreads.contractual : key === 'MARK' ? v.spreads.mark : v.spreads.entered }));
  const spreadCols = useMemo<SurfaceGridColumn<SpreadRow>[]>(() => [
    { id: 'source', header: 'Source', value: (s) => SPREAD_LABEL[s.key], flex: 2, minWidth: 170, cell: (s) => <span className={s.key === v.inputs.spreadFrom ? 'x-strong' : undefined}>{SPREAD_LABEL[s.key]}{s.key === v.inputs.spreadFrom ? ' (used)' : ''}</span> },
    { id: 'bps', header: 'Spread', kind: 'number', value: (s) => s.value, minWidth: 90, cell: (s) => <DerivedOr name={SPREAD_LABEL[s.key]} value={s.value} shown={bp(s.value)} how={() => spreadHow(v, book, s.key)} /> },
  ], [v, book]);

  return (
    <>
      <Section title="Inputs" aside="a run is an estimate until it is saved as a mark">
        <div className="x-fields">
          <div className="x-field x-field-wide">
            <span>Discount spread from</span>
            <Seg label="Discount spread from" options={sources} value={draft.spreadFrom} onChange={(k) => setDraft({ ...draft, spreadFrom: k })} />
          </div>
          <Field label="Spread entered (bp)" width={72} how={() => inputHow('Spread entered', draft.spreadBps || 'none', 'Typed here; used when Discount spread from is Entered.')}>
            <input inputMode="decimal" value={draft.spreadBps} placeholder="—" disabled={draft.spreadFrom !== 'ENTERED'} onChange={(e) => setDraft({ ...draft, spreadBps: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Market move (bp)" width={64} how={() => inputHow('Market move', `${draft.moveBps || 0} bp`, 'Added to the spread the source gives: how far spreads for loans like this have moved since. Typed here; 0 by default.')}>
            <input inputMode="decimal" value={draft.moveBps} placeholder="0" onChange={(e) => setDraft({ ...draft, moveBps: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Base rate (%)" width={72} how={() => baseHow(v)}>
            <input inputMode="decimal" value={draft.baseRatePct} placeholder={v.base.from === 'CURVE' ? 'curve' : fmtNum(v.base.nowPct, 2)} onChange={(e) => setDraft({ ...draft, baseRatePct: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Default rate a year (%)" width={64} how={() => inputHow('Default rate a year', `${draft.defaultRatePct || 0}%`, 'The chance the borrower defaults in a year. Typed here; 0 by default, so the value is of the promised cash flows.')}>
            <input inputMode="decimal" value={draft.defaultRatePct} placeholder="0" onChange={(e) => setDraft({ ...draft, defaultRatePct: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Recovery (%)" width={64} how={() => recoveryOnFile && book.security ? { title: 'Recovery', value: `${draft.recoveryPct}%`, formula: 'Defaults to the recovery rate on the security record.', rows: [{ label: 'Recovery rate on file', value: fmtPct(book.debt?.recoveryPct, 1), bind: { entityId: book.security.id, domainCode: 'SECURITY', code: 'CLO_MOODYS_RECOVERY_RATE', name: 'Recovery rate' } }] } : inputHow('Recovery', `${draft.recoveryPct}%`, 'No recovery rate on the record: 70% for a loan, 40% for a bond or note, unless typed here.')}>
            <input inputMode="decimal" value={draft.recoveryPct} onChange={(e) => setDraft({ ...draft, recoveryPct: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Expected life (yrs)" width={64} how={() => repaymentHow(v)}>
            <input inputMode="decimal" value={draft.lifeYears} placeholder="maturity" onChange={(e) => setDraft({ ...draft, lifeYears: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Repaid early on" width={140} how={() => inputHow('Repaid early on', draft.exitDate || 'on its terms', 'Blank leaves it to Expected life. A date repays the balance then, at par, as a refinancing would, and wins over Expected life.')}>
            <input type="date" value={draft.exitDate} min={v.asOfDate} max={v.maturity ?? undefined} onChange={(e) => setDraft({ ...draft, exitDate: e.target.value })} onKeyDown={onKey} />
          </Field>
        </div>
        <RunBar loading={loading} onRun={run} onReset={() => onRun(null)} note={`Cash flows from the terms on file: ${v.couponLabel || 'no coupon'}, maturing ${fmtDay(v.maturity)}, taken as repaid ${fmtDay(v.repayment.date)}, projected from ${fmtDay(v.projectedFrom)}.`} canSave={v.ok && v.price != null} save={save} onAskSave={() => setAsking(true)} />
        <SaveMark asking={asking} onCancel={() => setAsking(false)} save={save} what="the DCF value of" asOf={v.asOfDate} onSecurity positions={v.positions.length}
          figure={<DerivedOr name="DCF value" value={v.price} shown={fmtPrice(v.price)} how={() => dcfPriceHow(v)} />} />
      </Section>
      {!v.ok ? <p className="x-note">{v.reason}</p> : (
        <>
          <Section title="Value" aside={`per 100 of par, at ${fmtDay(v.asOfDate)}`}>
            <Tiles>
              <Tile label="DCF value" sub="per 100, clean"><DerivedOr name="DCF value" value={v.price} shown={fmtPrice(v.price)} how={() => dcfPriceHow(v)} /></Tile>
              <Tile label="Mark"><DerivedOr name="Price on file" value={v.markPrice} shown={fmtPrice(v.markPrice)} how={() => priceHow(book, v.markPrice)} /></Tile>
              <Tile label="DCF less mark" sub="points"><DerivedOr name="DCF less the mark" value={v.differencePts} shown={pts(v.differencePts)} how={() => differenceHow(v, book)} className={(v.differencePts ?? 0) < 0 ? 'x-dn' : undefined} /></Tile>
              <Tile label="Holdings at DCF" sub={`fair value on file ${fmtUsd(v.heldFairValue)}`}><DerivedOr name="DCF value of holdings" value={v.heldValue} shown={fmtUsd(v.heldValue)} how={() => heldValueHow(v, book)} /></Tile>
              <Tile label="Discount spread" sub={SPREAD_LABEL[v.inputs.spreadFrom]}><DerivedOr name="Discount spread" value={v.spreadBps} shown={bp(v.spreadBps)} how={() => usedSpreadHow(v, book)} /></Tile>
              <Tile label="Base rate now" sub={v.base.from === 'CURVE' ? 'forward curve' : v.base.from === 'NONE' ? 'none on file' : 'flat'}><DerivedOr name="Base rate" value={v.base.nowPct} shown={fmtPct(v.base.nowPct, 2)} how={() => baseHow(v)} /></Tile>
              <Tile label="Discount yield"><DerivedOr name="Discount yield" value={v.discountYieldPct} shown={fmtPct(v.discountYieldPct, 2)} how={() => yieldHow(v)} /></Tile>
              <Tile label="Spread duration"><DerivedOr name="Spread duration" value={v.spreadDuration} shown={`${fmtNum(v.spreadDuration, 2)} yrs`} how={() => durationHow(v)} /></Tile>
              <Tile label="Taken as repaid" sub={v.repayment.from === 'EXPECTED_LIFE' ? `expected life ${v.repayment.lifeYears} yrs` : v.repayment.from === 'ENTERED' ? 'date entered' : 'at maturity'}><DerivedOr name="Taken as repaid" value={v.repayment.date ? 1 : null} shown={fmtDay(v.repayment.date)} how={() => repaymentHow(v)} /></Tile>
              <Tile label="Average life"><DerivedOr name="Weighted average life" value={v.weightedLife} shown={`${fmtNum(v.weightedLife, 2)} yrs`} how={() => lifeHow(v)} /></Tile>
              <Tile label="Expected loss" sub="points"><DerivedOr name="Expected loss" value={v.expectedLossPts} shown={pts(v.expectedLossPts == null ? null : -v.expectedLossPts)} how={() => lossHow(v)} /></Tile>
            </Tiles>
            <Notes list={v.assumptions} />
          </Section>
          <Section title="Funds, spreads and sensitivity">
            <div className="acct-split-2">
              <Col title="By fund">
                <host.Grid<FundRow> rows={v.positions} columns={fundCols} rowId={(p) => p.positionId} height={gridHeight(v.positions.length, 48)} rowHeight={48} emptyMessage="No fund holds this security at the As Of date." />
              </Col>
              <div>
                <Col title="Discount spread by source">
                  <host.Grid<SpreadRow> rows={spreadRows} columns={spreadCols} rowId={(s) => s.key} height={gridHeight(spreadRows.length)} />
                </Col>
                <Col title="Value as the spread moves">
                  <host.Grid<SensRow> rows={v.sensitivity} columns={sensCols} rowId={(s) => String(s.moveBps)} height={gridHeight(v.sensitivity.length)} />
                </Col>
              </div>
            </div>
          </Section>
          <Section title="Cash flows" aside="per 100 of par">
            <host.Grid<DcfRow, DcfRow[]> rows={v.rows} columns={flowCols} rowId={(r) => r.date} totals={(rows) => [...rows]} totalLabel={() => 'Total'} height={gridHeight(v.rows.length + 1, 40)} />
          </Section>
        </>
      )}
    </>
  );
}

// ======================================================================== fund interests

function FundValuationView({ book, f, loading, onRun, save }: { book: SecurityBook; f: FundValuation; loading: boolean; onRun: (inputs: ValuationInputs | null) => void; save: SaveProps }) {
  const host = useSurfaceHost();
  const [asking, setAsking] = useState(false);
  const livePositions = book.positions.filter((p) => !p.hypothetical).length;
  const fromInputs = (a: FundAssumptions) => ({
    lifeYears: text(a.lifeYears), bow: text(a.bow), growthPct: text(a.growthPct), yieldPct: text(a.yieldPct), contributionPcts: a.contributionPcts.join(', '),
    discountPct: text(a.discountPct), vintageYear: text(a.vintageYear),
  });
  const [draft, setDraft] = useState(() => fromInputs(f.inputs));
  useEffect(() => { setDraft(fromInputs(f.inputs)); }, [f]);
  const run = () => {
    const out: Partial<FundAssumptions> = {};
    const set = (k: 'lifeYears' | 'bow' | 'growthPct' | 'yieldPct' | 'discountPct' | 'vintageYear', raw: string) => { const n = num(raw); if (n != null) out[k] = n; };
    set('lifeYears', draft.lifeYears); set('bow', draft.bow); set('growthPct', draft.growthPct); set('yieldPct', draft.yieldPct); set('discountPct', draft.discountPct); set('vintageYear', draft.vintageYear);
    const rates = draft.contributionPcts.split(/[,\s]+/).map(num).filter((n): n is number => n != null);
    if (rates.length) out.contributionPcts = rates;
    onRun(out);
  };
  const onKey = (event: React.KeyboardEvent) => { if (event.key === 'Enter') run(); };
  const paper = 'Takahashi and Alexander\'s published defaults are a 12-year life, bow 2.5 and contribution rates of 25%, 33.3% and 50%; growth 10% and discount 12% are set here and can be changed.';

  const yearCols = useMemo<SurfaceGridColumn<TaYear, TaYear[]>[]>(() => {
    const cell = (k: 'call' | 'distribution' | 'nav' | 'net' | 'presentValue', name: string) => (y: TaYear) => <Derived name={`${name}, year ${y.year}`} how={() => taYearHow(f, y)}>{fmtMoney(y[k])}</Derived>;
    const total = (k: 'call' | 'distribution' | 'net' | 'presentValue') => (_t: TaYear[], rows: readonly TaYear[]) => <Derived name={`Total ${k}`} how={() => taTotalHow(f, k)}>{fmtMoney(rows.reduce((s, y) => s + y[k], 0))}</Derived>;
    return [
      { id: 'year', header: 'Year', value: (y) => y.date, minWidth: 140, cell: (y) => <Derived name={`Year ${y.year}`} how={() => taYearHow(f, y)}>{`Year ${y.year}, ${fmtDay(y.date)}`}</Derived> },
      { id: 'age', header: 'Fund age', kind: 'number', value: (y) => y.age, minWidth: 90, cell: (y) => <Derived name={`Fund age, year ${y.year}`} how={() => vintageHow(f, book)}>{fmtNum(y.age, 1)}</Derived> },
      { id: 'call', header: 'Call', kind: 'number', value: (y) => y.call, minWidth: 110, cell: cell('call', 'Call'), total: total('call') },
      { id: 'dist', header: 'Distribution', kind: 'number', value: (y) => y.distribution, minWidth: 120, cell: cell('distribution', 'Distribution'), total: total('distribution') },
      { id: 'nav', header: 'NAV at end', kind: 'number', value: (y) => y.nav, minWidth: 120, cell: cell('nav', 'NAV at end') },
      { id: 'net', header: 'Net', kind: 'number', value: (y) => y.net, minWidth: 110, cell: cell('net', 'Net'), total: total('net') },
      { id: 'pv', header: 'Present value', kind: 'number', value: (y) => y.presentValue, minWidth: 120, cell: cell('presentValue', 'Present value'), total: total('presentValue') },
    ];
  }, [f, book]);

  const growths = [...new Set(f.sensitivity.map((s) => s.growthPct))];
  const discounts = [...new Set(f.sensitivity.map((s) => s.discountPct))];
  type SensRow = { growthPct: number };
  const sensCols = useMemo<SurfaceGridColumn<SensRow>[]>(() => [
    { id: 'g', header: 'Growth', kind: 'number', value: (r) => r.growthPct, minWidth: 90, cell: (r) => <Derived name={`Growth ${r.growthPct}`} how={() => taSensitivityHow(f, f.inputs.discountPct, r.growthPct)}>{fmtPct(r.growthPct, 1)}</Derived> },
    ...discounts.map((d): SurfaceGridColumn<SensRow> => ({
      id: `d${d}`, header: `${fmtPct(d, 1)} discount`, kind: 'number', minWidth: 110,
      value: (r) => f.sensitivity.find((s) => s.discountPct === d && s.growthPct === r.growthPct)?.value ?? null,
      cell: (r) => { const s = f.sensitivity.find((x) => x.discountPct === d && x.growthPct === r.growthPct); return <DerivedOr name={`Value at ${d}% and ${r.growthPct}%`} value={s?.value} shown={fmtUsd(s?.value)} how={() => taSensitivityHow(f, d, r.growthPct)} className={d === f.inputs.discountPct && r.growthPct === f.inputs.growthPct ? 'x-strong' : undefined} />; },
    })),
  ], [f]);

  return (
    <>
      <Section title="Inputs" aside="Takahashi-Alexander; a run is an estimate until it is saved as a mark">
        <div className="x-fields">
          <Field label="Fund life (years)" width={56} how={() => inputHow('Fund life', `${draft.lifeYears} years`, `Years from the vintage to the last distribution. ${paper}`)}>
            <input inputMode="decimal" value={draft.lifeYears} onChange={(e) => setDraft({ ...draft, lifeYears: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Vintage" width={64} how={() => vintageHow(f, book)}>
            <input inputMode="numeric" value={draft.vintageYear} placeholder={f.vintage.year != null ? String(f.vintage.year) : '—'} onChange={(e) => setDraft({ ...draft, vintageYear: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Contribution rates (%)" width={120} how={() => inputHow('Contribution rates', draft.contributionPcts, `Share of the commitment not yet called that is called in each year of the fund's life, first year first; the last rate carries on. ${paper}`)}>
            <input value={draft.contributionPcts} onChange={(e) => setDraft({ ...draft, contributionPcts: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Bow" width={56} how={() => inputHow('Bow', draft.bow, `How late distributions come: the distribution rate is (age / life) ^ bow, so a higher bow holds NAV longer. ${paper}`)}>
            <input inputMode="decimal" value={draft.bow} onChange={(e) => setDraft({ ...draft, bow: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Growth (%)" width={58} how={() => inputHow('Growth', `${draft.growthPct}%`, `How much NAV grows a year before distributions, net of fees. ${paper}`)}>
            <input inputMode="decimal" value={draft.growthPct} onChange={(e) => setDraft({ ...draft, growthPct: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Yield (%)" width={58} how={() => inputHow('Yield', `${draft.yieldPct}%`, 'The least share of NAV paid out each year, for a fund that pays income (real estate, credit). 0 for buyout.')}>
            <input inputMode="decimal" value={draft.yieldPct} onChange={(e) => setDraft({ ...draft, yieldPct: e.target.value })} onKeyDown={onKey} />
          </Field>
          <Field label="Discount rate (%)" width={58} how={() => inputHow('Discount rate', `${draft.discountPct}%`, `The return a buyer of the interest would want, a year: what the net cash flows are discounted at. ${paper}`)}>
            <input inputMode="decimal" value={draft.discountPct} onChange={(e) => setDraft({ ...draft, discountPct: e.target.value })} onKeyDown={onKey} />
          </Field>
        </div>
        <RunBar loading={loading} onRun={run} onReset={() => onRun(null)} note={`Starts from NAV carried to ${fmtDay(f.asOfDate)} and the commitment still to call.`} canSave={f.ok && f.value != null && livePositions > 0} save={save} onAskSave={() => setAsking(true)} />
        <SaveMark asking={asking} onCancel={() => setAsking(false)} save={save} what="the model value of" asOf={f.asOfDate} onSecurity={false} positions={livePositions}
          figure={<DerivedOr name="Value of our interest" value={f.value} shown={fmtUsd(f.value)} how={() => taValueHow(f)} />} />
      </Section>
      {!f.ok ? <p className="x-note">{f.reason}</p> : (
        <>
          <Section title="Value" aside={`at ${fmtDay(f.asOfDate)}`}>
            <Tiles>
              <Tile label="Value of our interest"><DerivedOr name="Value of our interest" value={f.value} shown={fmtUsd(f.value)} how={() => taValueHow(f)} /></Tile>
              <Tile label="NAV carried to today" sub={f.start.navDate ? `statement of ${fmtDay(f.start.navDate)}` : undefined}><DerivedOr name="NAV carried to today" value={f.start.nav} shown={fmtUsd(f.start.nav)} how={() => navStartHow(f, book)} /></Tile>
              <Tile label="Against NAV" sub="premium above zero"><DerivedOr name="Value against NAV" value={f.premiumPct} shown={`${(f.premiumPct ?? 0) > 0 ? '+' : ''}${fmtPct(f.premiumPct, 1)}`} how={() => premiumHow(f, book)} className={(f.premiumPct ?? 0) < 0 ? 'x-dn' : undefined} /></Tile>
              <Tile label="Calls to come"><DerivedOr name="Calls still to come" value={f.projected.calls} shown={fmtUsd(f.projected.calls)} how={() => projectedHow(f, 'call')} /></Tile>
              <Tile label="Distributions to come"><DerivedOr name="Distributions still to come" value={f.projected.distributions} shown={fmtUsd(f.projected.distributions)} how={() => projectedHow(f, 'distribution')} /></Tile>
              <Tile label="Never called"><DerivedOr name="Commitment never called" value={f.projected.lapsed} shown={fmtUsd(f.projected.lapsed)} how={() => lapsedHow(f, book)} /></Tile>
              <Tile label="TVPI at the end"><DerivedOr name="TVPI at the end" value={f.tvpiAtEnd} shown={fmtX(f.tvpiAtEnd)} how={() => endMultipleHow(f, book)} /></Tile>
              <Tile label="IRR at the end"><DerivedOr name="IRR at the end" value={f.irrAtEnd} shown={fmtRate(f.irrAtEnd)} how={() => endIrrHow(f, book)} /></Tile>
              <Tile label="Fund age" sub={f.vintage.year ? `vintage ${f.vintage.year}` : undefined}><DerivedOr name="Fund age" value={f.age} shown={`${fmtNum(f.age, 1)} yrs`} how={() => vintageHow(f, book)} /></Tile>
            </Tiles>
            <Notes list={f.assumptions} />
          </Section>
          <Section title="Projection and sensitivity">
            <div className="acct-split-2">
              <Col title="Calls, distributions and NAV by year">
                <BarChart
                  label="Projected calls, distributions and NAV by year"
                  labels={f.years.map((y) => `Y${y.year}`)}
                  series={[
                    { name: 'Calls', color: 4, values: f.years.map((y) => -y.call) },
                    { name: 'Distributions', color: 3, values: f.years.map((y) => y.distribution) },
                    { name: 'NAV at end', color: 1, values: f.years.map((y) => y.nav) },
                  ]}
                  fmt={fmtUsd}
                />
              </Col>
              <Col title="Value as growth and discount move">
                <host.Grid<SensRow> rows={growths.map((g) => ({ growthPct: g }))} columns={sensCols} rowId={(r) => String(r.growthPct)} height={gridHeight(growths.length)} />
              </Col>
            </div>
          </Section>
          <Section title="Cash flows by year">
            <host.Grid<TaYear, TaYear[]> rows={f.years} columns={yearCols} rowId={(y) => String(y.year)} totals={(rows) => [...rows]} totalLabel={() => 'Total'} height={gridHeight(f.years.length + 1, 40)} />
          </Section>
        </>
      )}
    </>
  );
}
