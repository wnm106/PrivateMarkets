'use client';

import { ChartFrame } from '@tapestrai/ui';
import type { ReactNode } from 'react';
import { formatMoney, type AccountingParts, type PositionParts } from '@/lib/accounting';
import { Fig, Pct, Section, Text } from './PositionViews';
import type { ScopedKey } from '@tapestrai/graphql/src/lib/accounting/working';
import { diffRows, mRow, pRow, ratioRows, toDerivation, tRow, useWorkings, wRow } from './working';

/**
 * The Overview tab each level of the Accounting page opens on: a book's GAV story and each position's
 * contribution, a position's value, P&L, accrual terms, key activity and trial balance, and a
 * facility's economics, key activity (draws, paydowns, contract rolls) and P&L across its holders.
 * What each says is built in packages/graphql/src/lib/accounting/overview.ts.
 */

type BookOverview = NonNullable<AccountingParts['overview']['data']>;
type PositionOverview = NonNullable<PositionParts['overview']['data']>;
export type Step = { key: string; label: string; amount: number; total: boolean };

export const BRIDGE_FORMULAS: Record<string, string> = {
  opening: 'Fair value (cost, accretion and unrealized) plus interest, PIK and fee receivable, the day before the period.',
  broughtIn: 'Opening balances taken on when accounting started, inside the period.',
  invested: 'Cost of purchases and draws, and accrued interest bought; PIK capitalized is left out, since it moves the PIK receivable into cost.',
  returned: 'The carrying value relieved by sales and paydowns: amortized cost relieved and the unrealized reversed on it. Proceeds are this plus the realized gain.',
  earned: 'Interest, PIK and fees accrued, plus discount accreted (a premium amortizing is negative).',
  collected: 'Interest and fees received in cash, which settle the receivable; PIK capitalized is left out.',
  revalued: 'The change in unrealized from marks, and the month-end FX revaluation of what is held in another currency.',
  other: 'Lines with any other cause, such as manual entries.',
  closing: 'Fair value plus interest, PIK and fee receivable at the end day.',
};

/** What each step of the GAV bridge is, for its working. */
const BRIDGE_WORK: Record<string, ScopedKey | undefined> = {
  opening: { kind: 'balance', balance: 'gav', at: 'opening' },
  broughtIn: { kind: 'balance', balance: 'gav', at: 'broughtIn' },
  invested: { kind: 'balance', balance: 'gav', at: 'added' },
  returned: { kind: 'balance', balance: 'gav', at: 'relieved' },
  earned: { kind: 'pnl', group: 'income' },
  collected: { kind: 'cash', flow: 'received', negate: true },
  revalued: { kind: 'balance', balance: 'gav', at: 'revalued' },
  other: { kind: 'balance', balance: 'gav', at: 'other' },
  closing: { kind: 'balance', balance: 'gav', at: 'closing' },
};

export const signed = (value: number) => (value > 0 ? 'acct-pos' : value < 0 ? 'acct-neg' : '');

/** A headline figure. */
export function Tile({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="acct-tile">
      <span className="acct-tile-label">{label}</span>
      <strong className="acct-tile-value">{children}</strong>
      {sub ? <small className="acct-tile-sub">{sub}</small> : null}
    </div>
  );
}

/** A link to the tab that shows a section in full. */
export function More<K extends string>({ to, label, onTab }: { to: K; label: string; onTab: (key: K) => void }) {
  return <button type="button" className="acct-linkbtn" onClick={() => onTab(to)}>{label}</button>;
}

export interface BarRow { key: string; label: string; from: number; to: number; tone: 'total' | 'up' | 'down' | 'muted'; value: number; onClick?: () => void }

/** Horizontal bars, one row each, drawn at the size shown: a waterfall when rows start where the last ended. */
export function Bars({ label, rows, floor = 0 }: { label: string; rows: BarRow[]; floor?: number }) {
  const rowHeight = 28;
  const top = 6;
  const bottom = 6;
  return (
    <ChartFrame label={label} height={rows.length * rowHeight + top + bottom}>
      {({ width }) => {
        const left = Math.min(220, Math.max(120, Math.round(width * 0.3)));
        const right = 112;
        const low = Math.min(floor, ...rows.map((row) => Math.min(row.from, row.to)));
        const high = Math.max(0, ...rows.map((row) => Math.max(row.from, row.to)));
        const span = high - low || 1;
        const x = (value: number) => left + ((value - low) / span) * Math.max(10, width - left - right);
        const chars = Math.max(8, Math.floor((left - 12) / 6.6));
        return (
          <>
            <line className="acct-chart-axis" x1={x(Math.max(low, 0))} x2={x(Math.max(low, 0))} y1={top - 2} y2={top + rows.length * rowHeight} />
            {rows.map((row, index) => {
              const y = top + index * rowHeight;
              const a = x(Math.min(row.from, row.to));
              const b = x(Math.max(row.from, row.to));
              const text = row.label.length > chars ? `${row.label.slice(0, chars - 1)}…` : row.label;
              return (
                <g key={row.key} className={row.onClick ? 'acct-chart-link' : undefined} onClick={row.onClick}>
                  <title>{`${row.label}: ${formatMoney(row.value)}`}</title>
                  <text className="acct-chart-label" x={left - 8} y={y + rowHeight / 2 + 4} textAnchor="end">{text}</text>
                  <rect className={`acct-chart-bar is-${row.tone}`} x={a} y={y + 6} width={Math.max(2, b - a)} height={rowHeight - 12} rx={2} />
                  <text className="acct-chart-value" x={b + 6} y={y + rowHeight / 2 + 4}>{formatMoney(row.value)}</text>
                </g>
              );
            })}
          </>
        );
      }}
    </ChartFrame>
  );
}

/**
 * Where a bridge's scale starts. GAV is large beside what moved it, so when every level is above zero
 * and the steps are small beside it, the scale starts below the lowest level, at a round figure, and
 * the totals are drawn from there; the chart says so.
 */
export function bridgeFloor(steps: Step[]): number {
  const levels: number[] = [];
  let level = 0;
  for (const step of steps) {
    if (step.total) level = step.amount;
    else level += step.amount;
    levels.push(level);
  }
  const low = Math.min(...levels);
  const high = Math.max(...levels);
  if (low <= 0 || high - low > high * 0.5) return 0;
  const raw = Math.max(0, low - (high - low) * 0.6);
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, raw))) - 1);
  return Math.floor(raw / unit) * unit;
}

/** The bridge as a waterfall: each step starts where the one before ended; totals rise from the scale's start. */
export function bridgeRows(steps: Step[], floor = 0): BarRow[] {
  let level = 0;
  return steps.map((step) => {
    if (step.total) {
      level = step.amount;
      return { key: step.key, label: step.label, from: floor, to: step.amount, tone: 'total' as const, value: step.amount };
    }
    const from = level;
    level += step.amount;
    return { key: step.key, label: step.label, from, to: level, tone: step.amount >= 0 ? 'up' as const : 'down' as const, value: step.amount };
  });
}

export function BridgeChart({ steps, name }: { steps: Step[]; name: string }) {
  const floor = bridgeFloor(steps);
  return (
    <div>
      <Bars label={`GAV bridge for ${name}`} rows={bridgeRows(steps, floor)} floor={floor} />
      {floor > 0 && <p className="acct-muted acct-chart-note">The scale starts at {formatMoney(floor)}, not zero, so the steps can be seen.</p>}
    </div>
  );
}

export function BridgeTable({ steps, check, name }: { steps: Step[]; check: number; name: string }) {
  return (
    <table className="acct-table">
      <tbody>
        {steps.map((step) => (
          <tr key={step.key} className={step.total ? 'acct-total-row' : undefined}>
            <td>{step.label}</td>
            <td className="num"><Fig strong={step.total} name={`${step.label}, ${name}`} work={BRIDGE_WORK[step.key]} value={step.amount} formula={BRIDGE_FORMULAS[step.key] || step.label} /></td>
          </tr>
        ))}
      </tbody>
      {check !== 0 && (
        <tfoot><tr><td>Does not roll by</td><td className="num"><Fig strong name={`Bridge check, ${name}`} value={check} formula="Closing less opening less every step: zero when the bridge rolls." rows={[...steps.map((step) => mRow(step.total ? step.label : `Step: ${step.label}`, step.amount)), mRow('= Does not roll by', check)]} /></td></tr></tfoot>
      )}
    </table>
  );
}

export function PnlByCause({ rows, total, name, period }: { rows: Array<{ key: string; label: string; amount: number }>; total: number; name: string; period: { from: string; to: string } }) {
  return (
    <table className="acct-table">
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}><td>{row.label}</td><td className="num"><Fig name={`${row.label}, ${name}`} work={{ kind: 'pnl', group: row.key }} value={row.amount} formula={`The ${row.label.toLowerCase()} lines of ${name} from ${period.from} to ${period.to}: income and gains positive.`} /></td></tr>
        ))}
      </tbody>
      <tfoot><tr><th>Total P&amp;L</th><th className="num"><Fig name={`Total P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={total} formula="Every income and expense line for the period, added up." /></th></tr></tfoot>
    </table>
  );
}

const returnText = (value: number | null) => (value == null ? '—' : `${value.toFixed(2)}%`);

function ReturnFigure({ name, period, annualized, days, positionId }: { name: string; period: number | null; annualized: number | null; days?: number; positionId?: string }) {
  const workings = useWorkings();
  const pnl = workings ? workings.valueOf({ kind: 'pnl', group: 'total', positionId }) : null;
  const gav = workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'opening', positionId }) : null;
  return (
    <>
      <Pct name={`Return on opening GAV, ${name}`} value={period} formula="P&L for the period over GAV the day before it opened." rows={ratioRows('P&L', pnl, 'Opening GAV', gav, wRow(workings, { kind: 'pnl', group: 'total', positionId }, 'P&L', pnl), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening', positionId }, 'Opening GAV', gav))} />
      <small className="acct-tile-sub"><Text name={`Annualized return, ${name}`} value={returnText(annualized)} formula="The period's return times 365 over the period's days: simple, not compounded." rows={[pRow('Period return', period), tRow('Days in the period', days ?? null), pRow('= Period return × 365 ÷ days', annualized)]} /> annualized</small>
    </>
  );
}

// -------------------------------------------------------------------------------------------------
// A book

export function BookOverviewTab({ tabs, onOpen, onTab }: { tabs: AccountingParts; onOpen: (positionId: string) => void; onTab: (key: 'today' | 'positions' | 'pnl' | 'transactions' | 'rollforward') => void }) {
  const data = tabs.overview.data as BookOverview | null;
  if (!data) return <p className="resp-note">The book has no roll-forward yet. Run the books to build its GAV story.</p>;
  const name = data.book;
  const workings = useWorkings();
  const bookGav = workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'closing' }) : null;
  const openGav = workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'opening' }) : null;
  const top = data.positions.filter((row) => row.positionId).slice(0, 12);
  const worst = data.positions.filter((row) => row.positionId && row.pnl < 0 && !top.includes(row)).slice(-4);
  const bars = [...top, ...worst].map((row) => ({ key: row.positionId || row.position, label: row.position, from: 0, to: row.pnl, tone: row.pnl >= 0 ? 'up' as const : 'down' as const, value: row.pnl, onClick: row.positionId ? () => onOpen(row.positionId!) : undefined }));
  const status = data.status;
  return (
    <div className="acct-tab">
      <p className="resp-note acct-status" role="status">
        {status.lockedThrough ? `Locked through ${status.lockedThrough}. ` : 'No day locked yet. '}
        {status.blocking ? <strong className="acct-neg">{status.blocking} blocking {status.blocking === 1 ? 'flag' : 'flags'}. </strong> : status.flags ? `${status.flags} flagged. ` : ''}
        {status.nextStep} <More to="today" label="Today" onTab={onTab} />
      </p>
      <Section title={`GAV story, ${data.period.from} to ${data.period.to}`} aside={<More to="rollforward" label="Roll-forward" onTab={onTab} />}>
        <div className="acct-tiles">
          <Tile label="GAV" sub={<>from <Fig name={`Opening GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'opening' }} value={data.gav.opening} formula={BRIDGE_FORMULAS.opening} /></>}>
            <Fig name={`GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'closing' }} value={data.gav.closing} formula={BRIDGE_FORMULAS.closing} />
          </Tile>
          <Tile label="Change in GAV"><span className={signed(data.gav.change)}><Fig name={`Change in GAV, ${name}`} value={data.gav.change} formula="Closing GAV less opening GAV: the bridge's steps added up." rows={diffRows('Closing GAV', bookGav, 'opening GAV', openGav, wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing' }, 'Closing GAV', bookGav), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening', negate: true }, 'Less opening GAV', openGav == null ? null : -openGav))} /></span></Tile>
          <Tile label="P&L" sub={<>income <Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={data.pnl.income} formula="Interest, PIK, accretion and fee and dividend income for the period." /></>}>
            <span className={signed(data.pnl.total)}><Fig name={`P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={data.pnl.total} formula="Every position's income and gains for the period: the Positions tab's total." /></span>
          </Tile>
          <Tile label="Return on GAV"><ReturnFigure name={name} period={data.pnl.return.periodPct} annualized={data.pnl.return.annualizedPct} /></Tile>
          <Tile label="Accrued income" sub={<>accruing <Fig name={`Accruing per day, ${name}`} value={data.accrual.perDay} formula="Interest, PIK and fees accrued plus discount accreted in the period, over its days." rows={[wRow(workings, { kind: 'pnl', group: 'carry' }, 'Interest, PIK and fees accrued', data.accrual.accrued), wRow(workings, { kind: 'pnl', group: 'amortization' }, 'Discount accreted', data.accrual.accretion), tRow('Days in the period', data.accrual.days), mRow('= Per day', data.accrual.perDay)]} /> a day</>}>
            <Fig name={`Accrued income receivable, ${name}`} work={{ kind: 'balance', balance: 'receivables', at: 'closing' }} value={data.gav.accruedIncome} formula="Interest, PIK and fee receivable at the end day: accrued and not yet received or capitalized." />
          </Tile>
          {data.gav.borrowings != null && (
            <Tile label="Borrowings"><Fig name={`Borrowings, ${name}`} work={{ kind: 'role', role: 'BORROWINGS', at: 'closing', negate: true }} value={data.gav.borrowings} formula="What the book owes its credit facilities at the end day, from the Borrowings tab. Not part of GAV." /></Tile>
          )}
        </div>
        <div className="acct-split-2">
          <BridgeChart steps={data.bridge} name={name} />
          <BridgeTable steps={data.bridge} check={data.bridgeCheck} name={name} />
        </div>
      </Section>
      <Section title="P&L and accrual" aside={<More to="pnl" label="Daily P&L" onTab={onTab} />}>
        <div className="acct-split-2">
          <PnlByCause rows={data.pnl.byCause} total={data.pnl.total} name={name} period={data.period} />
          <dl className="sup-facts">
            <dt>Interest, PIK and fees accrued</dt><dd><Fig name={`Accrued, ${name}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }} value={data.accrual.accrued} formula="Interest, PIK and fees accrued day by day on each lot's face over the period." /></dd>
            <dt>Discount accreted</dt><dd><Fig name={`Accretion, ${name}`} work={{ kind: 'pnl', group: 'amortization' }} value={data.accrual.accretion} formula="Discount accreted less premium amortized over the period, at each lot's yield or straight line." /></dd>
            <dt>Income collected in cash</dt><dd><Fig name={`Collected, ${name}`} work={{ kind: 'cash', flow: 'received' }} value={data.accrual.collected} formula="Interest and fees received in the period, settling the receivable." /></dd>
            <dt>PIK capitalized</dt><dd><Fig name={`PIK capitalized, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'received', negate: true }} value={data.accrual.pikCapitalized} formula="PIK added to par and cost in the period, settling the PIK receivable." /></dd>
            <dt>Receivable at the end</dt><dd><strong><Fig name={`Receivable, ${name}`} work={{ kind: 'balance', balance: 'receivables', at: 'closing' }} value={data.accrual.receivable} formula="Interest, PIK and fee receivable at the end day." /></strong></dd>
            <dt>Income and gains</dt><dd><Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={data.pnl.income} formula="Interest, PIK, accretion and fees." /> and <Fig name={`Gains, ${name}`} work={{ kind: 'pnl', group: 'gains' }} value={data.pnl.gains} formula="Realized and unrealized gains, FX and other: P&L less income." /></dd>
          </dl>
        </div>
      </Section>
      <Section title={`Each position's contribution (${data.positionCount})`} aside={<More to="positions" label="Positions" onTab={onTab} />}>
        {bars.length > 0 && <Bars label={`P&L by position for ${name}`} rows={bars} />}
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead>
              <tr><th>Position</th><th className="num">GAV</th><th className="num">Share of GAV</th><th className="num">Accrued income</th><th className="num">Income</th><th className="num">Gains</th><th className="num">P&amp;L</th><th className="num">Contribution (bps)</th><th className="num">Return</th></tr>
            </thead>
            <tbody>
              {data.positions.length === 0 && <tr><td colSpan={9} className="resp-note">No position has balances or P&amp;L in this period.</td></tr>}
              {data.positions.map((row) => {
                const open = () => row.positionId && onOpen(row.positionId);
                return (
                  <tr key={row.positionId || 'none'} className={row.positionId ? 'acct-link' : undefined} onClick={open}>
                    <td>{row.positionId ? <button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); open(); }}>{row.position}</button> : row.position}</td>
                    <td className="num"><Fig name={`GAV, ${row.position}`} work={{ kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }} value={row.gav} formula="Fair value plus interest, PIK and fee receivable at the end day." /></td>
                    <td className="num"><Pct name={`Share of GAV, ${row.position}`} value={row.gavSharePct} formula="The position's GAV over the book's GAV at the end day." rows={ratioRows(`GAV, ${row.position}`, workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }) : null, 'Book GAV', bookGav, wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }, `GAV, ${row.position}`, workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'closing', positionId: row.positionId || undefined }) : null), wRow(workings, { kind: 'balance', balance: 'gav', at: 'closing' }, 'Book GAV', bookGav))} /></td>
                    <td className="num"><Fig name={`Accrued income, ${row.position}`} work={{ kind: 'balance', balance: 'receivables', at: 'closing', positionId: row.positionId || undefined }} value={row.accruedIncome} formula="Interest, PIK and fee receivable at the end day." /></td>
                    <td className="num"><Fig name={`Income, ${row.position}`} work={{ kind: 'pnl', group: 'income', positionId: row.positionId || undefined }} value={row.income} formula="Interest, PIK, accretion and fees for the period." /></td>
                    <td className="num"><Fig name={`Gains, ${row.position}`} work={{ kind: 'pnl', group: 'gains', positionId: row.positionId || undefined }} value={row.gains} formula="Realized and unrealized gains, FX and other for the period." /></td>
                    <td className="num"><Fig strong name={`P&L, ${row.position}`} work={{ kind: 'pnl', group: 'total', positionId: row.positionId || undefined }} value={row.pnl} formula="Income plus gains for the period." /></td>
                    <td className="num"><Text name={`Contribution, ${row.position}`} value={row.contributionBps == null ? null : row.contributionBps.toFixed(1)} rows={[wRow(workings, { kind: 'pnl', group: 'total', positionId: row.positionId || undefined }, `P&L, ${row.position}`, row.pnl), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening' }, 'Book opening GAV', openGav), tRow('= P&L ÷ opening GAV × 10,000', row.contributionBps == null ? null : `${row.contributionBps.toFixed(1)} bps`)]} formula="The position's P&L over the book's opening GAV, in basis points. The positions add up to the book's return." /></td>
                    <td className="num"><Pct name={`Return, ${row.position}`} value={row.returnPct} rows={ratioRows(`P&L, ${row.position}`, row.pnl, 'Its opening GAV', workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'opening', positionId: row.positionId || undefined }) : null, wRow(workings, { kind: 'pnl', group: 'total', positionId: row.positionId || undefined }, `P&L, ${row.position}`, row.pnl), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening', positionId: row.positionId || undefined }, 'Its opening GAV', workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'opening', positionId: row.positionId || undefined }) : null))} formula="The position's P&L over its own opening GAV; none for a position opened in the period." /></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Book</th>
                <th className="num"><Fig name={`GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'closing' }} value={data.gav.closing} formula={BRIDGE_FORMULAS.closing} /></th>
                <th className="num">100.00%</th>
                <th className="num"><Fig name={`Accrued income, ${name}`} work={{ kind: 'balance', balance: 'receivables', at: 'closing' }} value={data.gav.accruedIncome} formula="Interest, PIK and fee receivable at the end day." /></th>
                <th className="num"><Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={data.pnl.income} formula="Interest, PIK, accretion and fees." /></th>
                <th className="num"><Fig name={`Gains, ${name}`} work={{ kind: 'pnl', group: 'gains' }} value={data.pnl.gains} formula="P&L less income." /></th>
                <th className="num"><Fig name={`P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={data.pnl.total} formula="Every position's P&L added up." /></th>
                <th className="num"><Text name={`Return, ${name}, bps`} value={data.pnl.return.periodPct == null ? null : (data.pnl.return.periodPct * 100).toFixed(1)} formula="The book's P&L over its opening GAV, in basis points." rows={[wRow(workings, { kind: 'pnl', group: 'total' }, 'P&L', data.pnl.total), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening' }, 'Opening GAV', openGav), tRow('= P&L ÷ opening GAV × 10,000', data.pnl.return.periodPct == null ? null : `${(data.pnl.return.periodPct * 100).toFixed(1)} bps`)]} /></th>
                <th className="num"><Pct name={`Return, ${name}`} value={data.pnl.return.periodPct} formula="The book's P&L over its opening GAV." rows={ratioRows('P&L', data.pnl.total, 'Opening GAV', openGav, wRow(workings, { kind: 'pnl', group: 'total' }, 'P&L', data.pnl.total), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening' }, 'Opening GAV', openGav))} /></th>
              </tr>
            </tfoot>
          </table>
        </div>
        {data.positionsLeftOut > 0 && <p className="resp-note">{data.positionsLeftOut} more positions are on the Positions tab.</p>}
      </Section>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// A position

export function PositionOverviewTab({ tabs, onTab, onFacility, securityId }: { tabs: PositionParts; onTab: (key: 'balances' | 'accruals' | 'activity' | 'ledger' | 'pnl') => void; onFacility: (securityId: string) => void; securityId: string | null }) {
  const data = tabs.overview.data as PositionOverview | null;
  if (!data) return <p className="resp-note">Loading the position…</p>;
  const name = data.position;
  const accruing = data.accruing;
  const workings = useWorkings();
  const entryWork = (entryId?: string): ScopedKey | undefined => (entryId ? { kind: 'entry', entryId } : undefined);
  return (
    <div className="acct-tab">
      <Section title={`Value and P&L, ${data.period.from} to ${data.period.to}`} aside={<More to="balances" label="Balances" onTab={onTab} />}>
        <div className="acct-tiles">
          <Tile label="GAV" sub={<>from <Fig name={`Opening GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'opening' }} value={data.value.openingGav} formula={BRIDGE_FORMULAS.opening} /></>}><Fig name={`GAV, ${name}`} work={{ kind: 'balance', balance: 'gav', at: 'closing' }} value={data.value.gav} formula={BRIDGE_FORMULAS.closing} /></Tile>
          <Tile label="Fair value" sub={<>par <Fig name={`Par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={data.value.par} formula="Face held at the end day, from the tax lots." /></>}><Fig name={`Fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={data.value.fairValue} formula="Amortized cost plus unrealized at the end day." /></Tile>
          <Tile label="Interest receivable"><Fig name={`Interest receivable, ${name}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'closing' }} value={data.value.interestReceivable} formula="Interest accrued and not yet received at the end day." /></Tile>
          <Tile label="P&L" sub={<>income <Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={data.pnl.income} formula="Interest, PIK, accretion and fees for the period." /></>}><span className={signed(data.pnl.total)}><Fig name={`P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={data.pnl.total} formula="Every income and expense line of the position for the period." /></span></Tile>
          <Tile label="Return on GAV"><ReturnFigure name={name} period={data.pnl.return.periodPct} annualized={data.pnl.return.annualizedPct} /></Tile>
        </div>
        <div className="acct-split-2">
          <BridgeChart steps={data.bridge} name={name} />
          <PnlByCause rows={data.pnl.byCause} total={data.pnl.total} name={name} period={data.period} />
        </div>
        {data.differencesOnFile.length > 0 && (
          <p className="resp-note resp-error">Differs from what is on file: {data.differencesOnFile.map((row, index) => <span key={row.balance}>{index ? ', ' : ''}{row.balance} by <Fig name={`${row.balance} difference`} value={row.difference} formula="Ours less the value on file at the end day." /></span>)}. See Balances.</p>
        )}
      </Section>
      <Section title="Accruing at" aside={<span className="acct-actions"><More to="accruals" label="Accruals" onTab={onTab} />{securityId && <button type="button" className="acct-linkbtn" onClick={() => onFacility(securityId)}>The facility</button>}</span>}>
        <div className="acct-split-2">
          <dl className="sup-facts">
            <dt>Rate</dt><dd><strong><Text name={`Rate, ${name}`} value={accruing.rate} work={{ kind: 'accrual', part: 'cash' }} formula="Index fixing plus spread (floored), or the fixed rate, in force at the end day." /></strong>{!accruing.accruing && accruing.note ? <small className="acct-sub acct-neg">{accruing.note}</small> : null}</dd>
            <dt>All-in rate</dt><dd><Pct name={`All-in rate, ${name}`} value={accruing.allInRatePct} work={{ kind: 'accrual', part: 'cash' }} formula="Index (at least the floor) plus spread, or the fixed rate." /></dd>
            <dt>PIK rate</dt><dd><Pct name={`PIK rate, ${name}`} value={accruing.pikRatePct} work={{ kind: 'accrual', part: 'pik' }} formula="The rate paid in kind." /></dd>
            <dt>Day count</dt><dd><Text name={`Day count, ${name}`} value={accruing.dayCount} work={{ kind: 'accrual', part: 'cash' }} formula="The day count of the terms in force." /></dd>
            <dt>Terms</dt><dd><Text name={`Terms, ${name}`} value={accruing.term} work={{ kind: 'accrual', part: 'cash' }} formula="The contract or term the rate comes from." />{accruing.source ? <small className="acct-sub">{accruing.source}</small> : null}</dd>
            <dt>Accruing per day</dt><dd><Fig name={`Accruing per day, ${name}`} value={accruing.perDay} rows={accruing.perDayOn ? [mRow('Face', accruing.perDayOn.face, `${accruing.perDayOn.from} to ${accruing.perDayOn.through}`), mRow('Interest accrued over the stretch', accruing.perDayOn.accrued), mRow('PIK accrued over the stretch', accruing.perDayOn.pik), tRow('Days', accruing.perDayOn.days), mRow('= Per day', accruing.perDay)] : undefined} formula={accruing.perDayOn ? `The latest accrual stretch, ${accruing.perDayOn.from} to ${accruing.perDayOn.through} on ${formatMoney(accruing.perDayOn.face)} face: its interest and PIK over its days.` : 'Nothing accrued in the period.'} /></dd>
          </dl>
          <dl className="sup-facts">
            <dt>Accrued in the period</dt><dd><Fig name={`Accrued, ${name}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }} value={accruing.accrued} formula="Every accrual stretch in the period: face x all-in rate x day-count fraction." /></dd>
            <dt>PIK accrued</dt><dd><Fig name={`PIK accrued, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'accrued' }} value={accruing.pikAccrued} formula="Face x PIK rate x day-count fraction, every stretch added up." /></dd>
            <dt>Discount accreted</dt><dd><Fig name={`Accreted, ${name}`} work={{ kind: 'pnl', group: 'amortization' }} value={accruing.amortized} formula="The change in the lots' amortized cost towards face over the period." /></dd>
            <dt>Interest payments due</dt><dd><Text name={`Payments due, ${name}`} rows={[tRow('Pay dates in the period', data.interest.due), tRow('Received in full', data.interest.settled), tRow('Short or over', data.interest.due - data.interest.settled)]} value={data.interest.due ? `${data.interest.settled} of ${data.interest.due} settled` : 'None in the period'} formula="Interest payments whose pay date fell in the period, and how many were received in full." /></dd>
            {data.interest.stillOwed > 0 && <><dt>Still owed</dt><dd><strong className="acct-neg"><Fig name={`Still owed, ${name}`} value={data.interest.stillOwed} rows={data.interest.latest ? [tRow('Latest payment due', data.interest.latest.payDate), mRow('Accrued for it', data.interest.latest.accrued), mRow('Received', data.interest.latest.received), mRow('Difference', data.interest.latest.difference), mRow('= Still owed, every payment due', data.interest.stillOwed)] : undefined} formula="Interest accrued for payments now due and not received." /></strong></dd></>}
            {data.interest.owedBack > 0 && <><dt>Owed back</dt><dd><Fig name={`Owed back, ${name}`} value={data.interest.owedBack} rows={data.interest.latest ? [mRow('Accrued for the latest payment', data.interest.latest.accrued), mRow('Received', data.interest.latest.received), mRow('= Owed back, every payment', data.interest.owedBack)] : undefined} formula="Interest received beyond what accrued." /></dd></>}
            <dt>Next payment</dt><dd>{data.interest.next ? <><Text name={`Next pay date, ${name}`} value={data.interest.next.payDate} formula={`The pay date of the interest for ${data.interest.next.for}.`} /> · <Fig name={`Accrued for the next payment, ${name}`} value={data.interest.next.accrued} formula="Cash interest accrued so far for the next payment." /></> : 'None in view'}</dd>
          </dl>
        </div>
      </Section>
      <Section title={`Key activity (${data.activityCount}) and trial balance`} aside={<span className="acct-actions"><More to="activity" label="Activity" onTab={onTab} /><More to="ledger" label={data.trialBalanceTies ? 'Trial balance' : 'Trial balance: does not balance'} onTab={onTab} /></span>}>
        <div className="acct-split-2">
          {data.keyActivity.length === 0 ? (
            <p className="resp-note">No trade, paydown, payment or mark in this period: the position only accrued.</p>
          ) : (
            <table className="acct-table">
              <thead><tr><th>Date</th><th>What</th><th className="num">Cash</th><th className="num">Cost</th><th className="num">P&amp;L</th></tr></thead>
              <tbody>
                {data.keyActivity.map((row, index) => (
                  <tr key={`${row.date}|${index}`}>
                    <td>{row.date}</td>
                    <td>{row.description}<small className="acct-sub">{row.status}</small></td>
                    <td className="num"><Fig name={`Cash, ${row.description}`} work={entryWork(row.entryId)} value={row.cash} formula="The entry's cash lines: in positive, out negative." /></td>
                    <td className="num"><Fig name={`Cost, ${row.description}`} work={entryWork(row.entryId)} value={row.cost} formula="The entry's lines in the investment cost account." /></td>
                    <td className="num"><Fig name={`P&L, ${row.description}`} work={entryWork(row.entryId)} value={row.pnl} formula="The entry's income and expense lines." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.trialBalance.length === 0 ? (
            <p className="resp-note">The position posts to no account in this period.</p>
          ) : (
            <table className="acct-table">
              <thead><tr><th>Account</th><th className="num">Opening</th><th className="num">Closing</th></tr></thead>
              <tbody>
                {data.trialBalance.map((row) => (
                  <tr key={row.account}>
                    <td>{row.account} {row.name}</td>
                    <td className="num"><Fig name={`${row.name} opening, ${name}`} work={{ kind: 'account', account: row.account, at: 'opening' }} value={row.opening} formula="The position's lines in this account the day before the period: debit positive, credit negative." /></td>
                    <td className="num"><Fig strong name={`${row.name} closing, ${name}`} work={{ kind: 'account', account: row.account, at: 'closing' }} value={row.closing} formula="Opening plus the period's debits less credits." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Section>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// A facility
