'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { ChartFrame } from '@tapestrai/ui';
import type { FundWaterfall, InvestorWaterfall, Tier, WaterfallOwner, WaterfallStep } from '../lib/campaigns';
import { day, exact, money, multiple, pct } from '../lib/format';
import { Derived, Empty, type Derivation } from './common';

const gridHeight = (rows: number, row = 40) => `${Math.min(520, 100 + Math.max(rows, 1) * row)}px`;

/** The same words Fund > Waterfall uses, so a figure reads the same on both screens. */
export const WATERFALL_HOW = {
  tier: 'A tier of the fund\'s waterfall. The investor runs its own share of a liquidation through the tiers in order (return of capital, preferred return, catch-up, then the split), each taking what the tiers before it left.',
  contributed: 'Every call on the investor in this fund, including what a close called to rebalance and the fee catch-up.',
  returned: 'Distributions to the investor in this fund, including what a later close paid it back on rebalancing.',
  capital: 'Capital the investor put in and has not had back: contributions less returns of capital.',
  preferred: 'The preferred return grown on the investor\'s own contributions from the day each was paid in, less what has been paid to it. A later close starts its return on the day it paid in.',
  distributable: 'What the investor would receive if the fund paid out its net assets at the As Of date, before carry: its capital account less the carry already allocated to it (or, with no capital accounts kept, net assets shared by capital put in less taken out).',
  carry: 'The carry receiver\'s part of the investor\'s tiers: the catch-up and its share of the split.',
  toInvestor: 'What the investor would receive after carry: its share of the liquidation less the carry.',
  multiple: 'What the investor would receive after carry plus what it has already been paid back, over what it contributed.',
  profit: 'The investor\'s share of the liquidation less the capital it has in: what the preferred return, catch-up and split share out.',
};

const TIER_CLASS: Record<string, string> = { capital: 't-cap', pref: 't-pref', catchUp: 't-cu', split: 't-split' };
const tierClass = (tier: Tier, index: number) => TIER_CLASS[tier.key] || ['t-cap', 't-pref', 't-cu', 't-split'][Math.min(index, 3)];

const ownerRows = (f: FundWaterfall, pick: (row: WaterfallOwner) => number) => f.owners.map((row) => ({ label: `${row.owner} (${row.className})`, sub: row.closeLabel ? `came in at ${row.closeLabel}, ${day(row.closeDate)}` : undefined, value: exact(pick(row)) }));

function figureHow(f: FundWaterfall, title: string, value: number | null, formula: string, pick: (row: WaterfallOwner) => number): () => Derivation {
  return () => ({ title: `${title}: ${f.fundName}`, value: exact(value), formula: `${formula} As of the As Of date, run on the fund's waterfall as Fund > Waterfall runs it.`, rows: ownerRows(f, pick) });
}

/** What the investor would get back through one fund's tiers, as a bar from nothing to its share of a liquidation. */
function TierBar({ f }: { f: FundWaterfall }) {
  const tiers = f.investor?.tiers || [];
  const total = Math.max(1, tiers.reduce((sum, tier) => sum + tier.total, 0));
  return (
    <div className="x-chartbox">
      <ChartFrame className="x-chart" label={`What the investor gets back in ${f.fundName}, tier by tier`} height={72}>
        {({ width }) => {
          const w = Math.max(0, width - 2);
          const x = (v: number) => 1 + (v / total) * w;
          let at = 0;
          return (
            <g>
              <rect x={1} y={10} width={w} height={26} rx={4} className="x-seg-bg" />
              {tiers.flatMap((tier, index) => {
                const parts = [{ key: `${tier.key}-lp`, v: tier.lp, cls: `${tierClass(tier, index)}`, who: 'to the investor' }, { key: `${tier.key}-gp`, v: tier.gp, cls: 'x-seg-gp', who: 'to carry' }];
                return parts.map((part) => {
                  const from = at;
                  at += part.v;
                  return part.v > 0 ? <rect key={part.key} x={x(from)} y={10} width={Math.max(1, x(at) - x(from))} height={26} className={part.cls}><title>{`${tier.label}, ${part.who}: ${exact(part.v)}`}</title></rect> : null;
                });
              })}
              <text x={1} y={58} className="x-ax">$0</text>
              <text x={width - 1} y={58} textAnchor="end" className="x-ax">{`${money(total)} share of a liquidation`}</text>
            </g>
          );
        }}
      </ChartFrame>
      <div className="x-legend">
        {tiers.map((tier, index) => (
          <span key={tier.key}><i className={`x-sw ${tierClass(tier, index)}`} />
            <Derived name={`${tier.label} tier`} how={() => ({ title: `${tier.label}: ${f.fundName}`, value: exact(tier.total), formula: WATERFALL_HOW.tier, rows: [{ label: 'To the investor', value: exact(tier.lp) }, { label: 'To carry', value: exact(tier.gp) }] })}>{tier.label} {money(tier.total)}</Derived>
          </span>
        ))}
        <span><i className="x-sw x-seg-gp" /><Derived name="Carry" how={figureHow(f, 'Carry', f.investor?.carry ?? null, WATERFALL_HOW.carry, (row) => row.carry)}>Carry {money(f.investor?.carry)}</Derived></span>
      </div>
    </div>
  );
}

function TierGrid({ f }: { f: FundWaterfall }) {
  const host = useSurfaceHost();
  const tiers = f.investor?.tiers || [];
  const columns = useMemo<SurfaceGridColumn<Tier>[]>(() => [
    { id: 'tier', header: 'Tier', value: (t) => t.label, minWidth: 200, flex: 2, cell: (t) => <Derived name={`${t.label} tier`} how={() => ({ title: `${t.label}: ${f.fundName}`, value: exact(t.total), formula: WATERFALL_HOW.tier, rows: f.owners.map((row) => ({ label: row.owner, value: exact(row.tiers.find((x) => x.key === t.key)?.total ?? 0) })) })}>{t.label}</Derived> },
    { id: 'total', header: 'Paid through the tier', kind: 'number', value: (t) => t.total, minWidth: 170, cell: (t) => <Derived name={`${t.label}, paid`} how={() => ({ title: `${t.label}: paid through the tier`, value: exact(t.total), formula: 'What the tier takes of the investor\'s share of a liquidation, after the tiers before it.', rows: [{ label: 'To the investor', value: exact(t.lp) }, { label: 'To carry', value: exact(t.gp) }] })}>{exact(t.total)}</Derived> },
    { id: 'lp', header: 'To the investor', kind: 'number', value: (t) => t.lp, minWidth: 150, cell: (t) => <Derived name={`${t.label}, to the investor`} how={() => ({ title: `${t.label}: to the investor`, value: exact(t.lp), formula: 'The investor\'s part of what the tier pays.', rows: f.owners.map((row) => ({ label: row.owner, value: exact(row.tiers.find((x) => x.key === t.key)?.lp ?? 0) })) })}>{exact(t.lp)}</Derived> },
    { id: 'gp', header: 'To carry', kind: 'number', value: (t) => t.gp, minWidth: 130, cell: (t) => <Derived name={`${t.label}, to carry`} how={() => ({ title: `${t.label}: to carry`, value: exact(t.gp), formula: WATERFALL_HOW.carry, rows: f.owners.map((row) => ({ label: row.owner, value: exact(row.tiers.find((x) => x.key === t.key)?.gp ?? 0) })) })}>{exact(t.gp)}</Derived> },
  ], [f]);
  return <host.Grid<Tier> rows={tiers} columns={columns} rowId={(t) => t.key} height={gridHeight(tiers.length)} rowHeight={40} emptyMessage="No tier pays anything yet." />;
}

function StepsGrid({ f, owner }: { f: FundWaterfall; owner: WaterfallOwner }) {
  const host = useSurfaceHost();
  type Row = WaterfallStep & { id: string };
  const rows: Row[] = owner.steps.map((step, index) => ({ ...step, id: `${index}` }));
  const stepHow = (step: WaterfallStep, what: string, value: number, formula: string) => () => ({
    title: `${what}: ${step.what}, ${day(step.date)}`, value: exact(value), formula,
    rows: [
      { label: 'Amount', value: exact(step.amount) }, { label: 'Days since the step before', value: String(step.days) },
      { label: 'Preferred return grown over them', value: exact(step.accrued) }, { label: 'Paid to preferred return', value: exact(step.toPreferred) },
      { label: 'Paid to capital', value: exact(step.toCapital) }, { label: 'Capital after', value: exact(step.capital) }, { label: 'Preferred return owed after', value: exact(step.preferred) },
    ],
  });
  const preferredFormula = `${f.terms ? `${pct(f.terms.preferredPercent)} a year, ${f.terms.compounding === 'COMPOUND' ? 'compounded' : 'simple'}, ` : ''}on capital outstanding over the days since the step before.`;
  const columns: SurfaceGridColumn<Row>[] = [
    { id: 'date', header: 'Date', value: (r) => r.date, minWidth: 120, cell: (r) => <Derived name="Step date" how={stepHow(r, 'Date', r.amount, 'The day of the contribution or return, or the As Of date for the preferred return grown to it.')}>{day(r.date)}</Derived> },
    { id: 'what', header: 'What', value: (r) => r.what, minWidth: 220, flex: 2, cell: (r) => <Derived name="Step" how={stepHow(r, 'Step', r.amount, r.close ? `Part of close ${r.close}.` : 'A contribution, a return or the preferred return grown to the As Of date.')}>{r.what}{r.close ? <small className="x-nil"> close {r.close}</small> : null}</Derived> },
    { id: 'amount', header: 'In (+) or back (−)', kind: 'number', value: (r) => r.amount, minWidth: 150, cell: (r) => <Derived name="Step amount" how={stepHow(r, 'Amount', r.amount, 'A contribution is positive, a return negative.')}>{r.asOf ? '—' : exact(r.amount)}</Derived> },
    { id: 'accrued', header: 'Preferred grown', kind: 'number', value: (r) => r.accrued, minWidth: 140, cell: (r) => <Derived name="Preferred grown" how={stepHow(r, 'Preferred return grown', r.accrued, preferredFormula)}>{exact(r.accrued)}</Derived> },
    { id: 'capital', header: 'Capital outstanding', kind: 'number', value: (r) => r.capital, minWidth: 160, cell: (r) => <Derived name="Capital outstanding" how={stepHow(r, 'Capital outstanding', r.capital, WATERFALL_HOW.capital)}>{exact(r.capital)}</Derived> },
    { id: 'preferred', header: 'Preferred owed', kind: 'number', value: (r) => r.preferred, minWidth: 140, cell: (r) => <Derived name="Preferred owed" how={stepHow(r, 'Preferred return owed', r.preferred, WATERFALL_HOW.preferred)}>{exact(r.preferred)}</Derived> },
  ];
  return <host.Grid<Row> rows={rows} columns={columns} rowId={(r) => r.id} height={gridHeight(rows.length)} rowHeight={40} emptyMessage="No contribution or return yet." />;
}

function FundPanel({ f, investorName }: { f: FundWaterfall; investorName: string }) {
  const host = useSurfaceHost();
  const [ownerCode, setOwnerCode] = useState<string | null>(null);
  const owner = f.owners.find((row) => row.code === ownerCode) || f.owners[0] || null;
  const link = host.href(`/accounting?book=${encodeURIComponent(f.fundId)}&tab=fund&part=waterfall&waterfall=investor${owner ? `&owner=${encodeURIComponent(owner.code)}` : ''}`);
  if (f.status !== 'RUN' || !f.investor || !owner) {
    return (
      <div className="da-panel x-kycpanel">
        <section>
          <h4>{f.fundName}</h4>
          <p className="x-kycnote"><Derived name="Why not run" how={() => ({ title: `${f.fundName}: not run for ${investorName}`, value: f.status, formula: f.note, rows: [{ label: 'Commitments to the fund', value: String(f.commitments) }, ...f.notPaying.map((row) => ({ label: `${row.owner} (${row.className})`, value: row.why }))] })}>{f.note}</Derived></p>
          {f.status !== 'NO_BOOK' && <p className="x-kycnote"><a href={link}>Open the fund&apos;s waterfall in Accounting</a></p>}
        </section>
      </div>
    );
  }
  const inv = f.investor;
  const terms = f.terms;
  return (
    <div className="da-panel x-kycpanel">
      <section>
        <h4>How {investorName} gets its capital back in {f.fundName}</h4>
        <p className="x-kycnote">
          A liquidation at the As Of date would pay it <Derived name="Share of the liquidation" how={figureHow(f, 'Share of the liquidation', inv.distributable, WATERFALL_HOW.distributable, (row) => row.distributable)}>{exact(inv.distributable)}</Derived> before carry.
          The tiers give <Derived name="To the investor" how={figureHow(f, 'To the investor', inv.toInvestor, WATERFALL_HOW.toInvestor, (row) => row.toInvestor)}>{exact(inv.toInvestor)}</Derived> to the investor and <Derived name="Carry" how={figureHow(f, 'Carry', inv.carry, WATERFALL_HOW.carry, (row) => row.carry)}>{exact(inv.carry)}</Derived> to carry
          {f.shareOfFundCarry != null && <> (<Derived name="Share of the fund's carry" how={() => ({ title: `Share of ${f.fundName}'s carry`, value: pct(f.shareOfFundCarry! * 100), formula: 'The carry the investor bears over the carry the whole fund would pay on the same liquidation.', rows: [{ label: 'This investor', value: exact(inv.carry) }, { label: 'The fund', value: exact(f.fund?.earned ?? null) }] })}>{pct(f.shareOfFundCarry * 100)} of the fund&apos;s</Derived>)</>}.
        </p>
        <TierBar f={f} />
        <TierGrid f={f} />
      </section>
      <section>
        <h4>Capital in and out</h4>
        {f.owners.length > 1 && (
          <label className="x-pick">Interest
            <select value={owner.code} onChange={(event) => setOwnerCode(event.target.value)}>
              {f.owners.map((row) => <option key={row.code} value={row.code}>{row.className}</option>)}
            </select>
          </label>
        )}
        <StepsGrid f={f} owner={owner} />
      </section>
      <section>
        <h4>Terms</h4>
        <dl className="x-kycdl">
          <div><dt>Carry</dt><dd><Derived name="Carry rate" how={() => ({ title: 'Carry terms', value: terms ? pct(terms.carryPercent) : '—', formula: 'The fund\'s carry terms, set under Fees and carry in Accounting.', rows: terms ? [{ label: 'Preferred return', value: `${pct(terms.preferredPercent)} ${terms.compounding === 'COMPOUND' ? 'compounded' : 'simple'}` }, { label: 'Catch-up', value: pct(terms.catchUpPercent) }] : [] })}>{terms ? pct(terms.carryPercent) : '—'}</Derived></dd></div>
          <div><dt>Preferred return</dt><dd><Derived name="Preferred rate" how={() => ({ title: 'Preferred return', value: terms ? pct(terms.preferredPercent) : '—', formula: WATERFALL_HOW.preferred })}>{terms ? `${pct(terms.preferredPercent)} a year, ${terms.compounding === 'COMPOUND' ? 'compounded' : 'simple'}` : '—'}</Derived></dd></div>
          <div><dt>Catch-up</dt><dd><Derived name="Catch-up" how={() => ({ title: 'Catch-up', value: terms ? pct(terms.catchUpPercent) : '—', formula: 'The share of what is left after the preferred return that goes to carry until it has its full share of the profit.' })}>{terms ? (terms.catchUpPercent === 0 ? 'None' : pct(terms.catchUpPercent)) : '—'}</Derived></dd></div>
          <div><dt>Class</dt><dd><Derived name="Class" how={() => ({ title: 'The investor\'s class', value: owner.className, formula: 'The class the investor\'s interest is in. Its class pays carry, so the waterfall runs for it.', rows: [{ label: 'Commitment', value: exact(owner.commitment) }] })}>{owner.className}</Derived></dd></div>
          <div><dt>Came in at</dt><dd><Derived name="Close" how={() => ({ title: 'The close the investor came in at', value: owner.closeLabel || 'Not in a close', formula: 'Its preferred return runs from the days it paid in.', rows: [{ label: 'Date', value: day(owner.closeDate) }] })}>{owner.closeLabel ? `${owner.closeLabel}, ${day(owner.closeDate)}` : 'Not in a close'}</Derived></dd></div>
          <div><dt>Run on</dt><dd><Derived name="Waterfall basis" how={() => ({ title: 'What the waterfall is run on', value: f.waterfallBasis || '—', formula: f.waterfallBasis || '' })}>{f.waterfallBasis ? (f.waterfallBasis.startsWith('Each') ? 'Capital accounts before carry' : 'Net assets by capital') : '—'}</Derived><small><a href={link}>Open in Accounting</a></small></dd></div>
        </dl>
        {f.flags.map((flag) => <p key={flag} className="x-kycnote x-warn">{flag}</p>)}
      </section>
    </div>
  );
}

export function WaterfallTab({ data, fundId, onFund }: { data: InvestorWaterfall; fundId: string | null; onFund: (id: string | null) => void }) {
  const chosen = data.funds.find((row) => row.fundId === fundId) || data.funds[0] || null;
  const t = data.totals;
  const run = data.funds.filter((row) => row.status === 'RUN');
  const totalHow = (title: string, value: number | null, formula: string, pick: (f: NonNullable<FundWaterfall['investor']>) => number) => () => ({
    title: `${title}: every fund run`, value: exact(value), formula: `${formula} Added up over the funds whose waterfall runs for the investor.`,
    rows: run.map((f) => ({ label: f.fundName, value: exact(pick(f.investor!)) })),
  });
  if (!data.funds.length) return <Empty>{data.investorName} has no commitment to a fund at the As Of date, so there is no waterfall to show.</Empty>;
  return (
    <>
      <div className="da-facts x-wfacts" role="group" aria-label="Across the funds run">
        <div className="da-fact"><span>Funds run</span><strong><Derived name="Funds run" how={() => ({ title: 'Funds whose waterfall runs for the investor', value: `${t.run} of ${t.funds}`, formula: 'A fund runs when its book keeps owners, one of them is this investor, its class pays carry and the carry terms are set.', rows: data.funds.map((f) => ({ label: f.fundName, value: f.status === 'RUN' ? 'Run' : f.note })) })}>{t.run} of {t.funds}</Derived></strong></div>
        <div className="da-fact"><span>Contributed</span><strong><Derived name="Contributed" how={totalHow('Contributed', t.contributed, WATERFALL_HOW.contributed, (f) => f.contributed)}>{money(t.contributed)}</Derived></strong></div>
        <div className="da-fact"><span>Paid back</span><strong><Derived name="Paid back" how={totalHow('Paid back', t.returned, WATERFALL_HOW.returned, (f) => f.returned)}>{money(t.returned)}</Derived></strong></div>
        <div className="da-fact"><span>Capital outstanding</span><strong><Derived name="Capital outstanding" how={totalHow('Capital outstanding', t.capital, WATERFALL_HOW.capital, (f) => f.capital)}>{money(t.capital)}</Derived></strong></div>
        <div className="da-fact"><span>Preferred owed</span><strong><Derived name="Preferred owed" how={totalHow('Preferred return owed', t.preferredOutstanding, WATERFALL_HOW.preferred, (f) => f.preferredOutstanding)}>{money(t.preferredOutstanding)}</Derived></strong></div>
        <div className="da-fact"><span>Would receive</span><strong><Derived name="Would receive" how={totalHow('Would receive after carry', t.toInvestor, WATERFALL_HOW.toInvestor, (f) => f.toInvestor)}>{money(t.toInvestor)}</Derived></strong></div>
        <div className="da-fact"><span>Carry borne</span><strong><Derived name="Carry borne" how={totalHow('Carry borne', t.carry, WATERFALL_HOW.carry, (f) => f.carry)}>{money(t.carry)}</Derived></strong></div>
        <div className="da-fact"><span>Net multiple</span><strong><Derived name="Net multiple" how={() => ({ title: 'Net multiple across the funds run', value: multiple(t.netMultiple), formula: WATERFALL_HOW.multiple, rows: [{ label: 'Would receive', value: exact(t.toInvestor) }, { label: 'Already paid back', value: exact(t.returned) }, { label: 'Contributed', value: exact(t.contributed) }] })}>{multiple(t.netMultiple)}</Derived></strong></div>
      </div>
      <div className="x-kyc">
        <nav className="x-kyctree" aria-label="Funds">
          <h3>Funds</h3>
          <ul role="tree">
            {data.funds.map((f) => (
              <li key={f.fundId} role="treeitem" aria-selected={f.fundId === chosen?.fundId}>
                <button type="button" className={f.fundId === chosen?.fundId ? 'on' : ''} onClick={() => onFund(f.fundId === data.funds[0]?.fundId ? null : f.fundId)}>
                  <b>{f.fundName}</b>
                  <span>
                    {f.status === 'RUN' && f.investor
                      ? <Derived name="Would receive" how={figureHow(f, 'To the investor', f.investor.toInvestor, WATERFALL_HOW.toInvestor, (row) => row.toInvestor)}>{money(f.investor.toInvestor)} to it, {money(f.investor.carry)} carry</Derived>
                      : <Derived name="Not run" how={() => ({ title: `${f.fundName}: not run`, value: f.status, formula: f.note })}>{f.status === 'PAYS_NO_CARRY' ? 'Pays no carry' : f.status === 'NO_BOOK' ? 'No book here' : f.status === 'PENDING' ? 'Being worked out' : 'Not run'}</Derived>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        {chosen && <FundPanel key={chosen.fundId} f={chosen} investorName={data.investorName} />}
      </div>
    </>
  );
}
