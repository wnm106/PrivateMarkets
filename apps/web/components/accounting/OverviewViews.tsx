'use client';

import { ChartFrame } from '@tapestrai/ui';
import type { ReactNode } from 'react';
import { formatMoney, type AccountingTabs, type FacilityTabs, type PositionTabs } from '@/lib/accounting';
import { Fig, Pct, Section, Text } from './PositionViews';

/**
 * The Overview tab each level of the Accounting page opens on: a book's GAV story and each position's
 * contribution, a position's value, P&L, accrual terms, key activity and trial balance, and a
 * facility's economics, key activity (draws, paydowns, contract rolls) and P&L across its holders.
 * What each says is built in packages/graphql/src/lib/accounting/overview.ts.
 */

type BookOverview = NonNullable<AccountingTabs['overview']['data']>;
type PositionOverview = NonNullable<PositionTabs['overview']['data']>;
type FacilityOverview = NonNullable<FacilityTabs['overview']['data']>;
type Step = { key: string; label: string; amount: number; total: boolean };

const BRIDGE_FORMULAS: Record<string, string> = {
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

const signed = (value: number) => (value > 0 ? 'acct-pos' : value < 0 ? 'acct-neg' : '');

/** A headline figure. */
function Tile({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="acct-tile">
      <span className="acct-tile-label">{label}</span>
      <strong className="acct-tile-value">{children}</strong>
      {sub ? <small className="acct-tile-sub">{sub}</small> : null}
    </div>
  );
}

/** A link to the tab that shows a section in full. */
function More<K extends string>({ to, label, onTab }: { to: K; label: string; onTab: (key: K) => void }) {
  return <button type="button" className="acct-linkbtn" onClick={() => onTab(to)}>{label}</button>;
}

interface BarRow { key: string; label: string; from: number; to: number; tone: 'total' | 'up' | 'down'; value: number; onClick?: () => void }

/** Horizontal bars, one row each, drawn at the size shown: a waterfall when rows start where the last ended. */
function Bars({ label, rows, floor = 0 }: { label: string; rows: BarRow[]; floor?: number }) {
  const rowHeight = 28;
  const top = 6;
  const bottom = 6;
  return (
    <ChartFrame label={label} height={rows.length * rowHeight + top + bottom}>
      {({ width }) => {
        const left = Math.min(190, Math.max(120, Math.round(width * 0.3)));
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
function bridgeFloor(steps: Step[]): number {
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
function bridgeRows(steps: Step[], floor = 0): BarRow[] {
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

function BridgeChart({ steps, name }: { steps: Step[]; name: string }) {
  const floor = bridgeFloor(steps);
  return (
    <div>
      <Bars label={`GAV bridge for ${name}`} rows={bridgeRows(steps, floor)} floor={floor} />
      {floor > 0 && <p className="acct-muted acct-chart-note">The scale starts at {formatMoney(floor)}, not zero, so the steps can be seen.</p>}
    </div>
  );
}

function BridgeTable({ steps, check, name }: { steps: Step[]; check: number; name: string }) {
  return (
    <table className="acct-table">
      <tbody>
        {steps.map((step) => (
          <tr key={step.key} className={step.total ? 'acct-total-row' : undefined}>
            <td>{step.label}</td>
            <td className="num"><Fig strong={step.total} name={`${step.label}, ${name}`} value={step.amount} formula={BRIDGE_FORMULAS[step.key] || step.label} /></td>
          </tr>
        ))}
      </tbody>
      {check !== 0 && (
        <tfoot><tr><td>Does not roll by</td><td className="num"><Fig strong name={`Bridge check, ${name}`} value={check} formula="Closing less opening less every step: zero when the bridge rolls." /></td></tr></tfoot>
      )}
    </table>
  );
}

function PnlByCause({ rows, total, name, period }: { rows: Array<{ key: string; label: string; amount: number }>; total: number; name: string; period: { from: string; to: string } }) {
  return (
    <table className="acct-table">
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}><td>{row.label}</td><td className="num"><Fig name={`${row.label}, ${name}`} value={row.amount} formula={`The ${row.label.toLowerCase()} lines of ${name} from ${period.from} to ${period.to}: income and gains positive.`} /></td></tr>
        ))}
      </tbody>
      <tfoot><tr><th>Total P&amp;L</th><th className="num"><Fig name={`Total P&L, ${name}`} value={total} formula="Every income and expense line for the period, added up." /></th></tr></tfoot>
    </table>
  );
}

const returnText = (value: number | null) => (value == null ? '—' : `${value.toFixed(2)}%`);

function ReturnFigure({ name, period, annualized }: { name: string; period: number | null; annualized: number | null }) {
  return (
    <>
      <Pct name={`Return on opening GAV, ${name}`} value={period} formula="P&L for the period over GAV the day before it opened." />
      <small className="acct-tile-sub"><Text name={`Annualized return, ${name}`} value={returnText(annualized)} formula="The period's return times 365 over the period's days: simple, not compounded." /> annualized</small>
    </>
  );
}

// -------------------------------------------------------------------------------------------------
// A book

export function BookOverviewTab({ tabs, onOpen, onTab }: { tabs: AccountingTabs; onOpen: (positionId: string) => void; onTab: (key: 'today' | 'positions' | 'pnl' | 'transactions' | 'rollforward') => void }) {
  const data = tabs.overview.data as BookOverview | null;
  if (!data) return <p className="resp-note">The book has no roll-forward yet. Run the books to build its GAV story.</p>;
  const name = data.book;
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
          <Tile label="GAV" sub={<>from <Fig name={`Opening GAV, ${name}`} value={data.gav.opening} formula={BRIDGE_FORMULAS.opening} /></>}>
            <Fig name={`GAV, ${name}`} value={data.gav.closing} formula={BRIDGE_FORMULAS.closing} />
          </Tile>
          <Tile label="Change in GAV"><span className={signed(data.gav.change)}><Fig name={`Change in GAV, ${name}`} value={data.gav.change} formula="Closing GAV less opening GAV: the bridge's steps added up." /></span></Tile>
          <Tile label="P&L" sub={<>income <Fig name={`Income, ${name}`} value={data.pnl.income} formula="Interest, PIK, accretion and fee and dividend income for the period." /></>}>
            <span className={signed(data.pnl.total)}><Fig name={`P&L, ${name}`} value={data.pnl.total} formula="Every position's income and gains for the period: the Positions tab's total." /></span>
          </Tile>
          <Tile label="Return on GAV"><ReturnFigure name={name} period={data.pnl.return.periodPct} annualized={data.pnl.return.annualizedPct} /></Tile>
          <Tile label="Accrued income" sub={<>accruing <Fig name={`Accruing per day, ${name}`} value={data.accrual.perDay} formula="Interest, PIK and fees accrued plus discount accreted in the period, over its days." /> a day</>}>
            <Fig name={`Accrued income receivable, ${name}`} value={data.gav.accruedIncome} formula="Interest, PIK and fee receivable at the end day: accrued and not yet received or capitalized." />
          </Tile>
          {data.gav.borrowings != null && (
            <Tile label="Borrowings"><Fig name={`Borrowings, ${name}`} value={data.gav.borrowings} formula="What the book owes its credit facilities at the end day, from the Borrowings tab. Not part of GAV." /></Tile>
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
            <dt>Interest, PIK and fees accrued</dt><dd><Fig name={`Accrued, ${name}`} value={data.accrual.accrued} formula="Interest, PIK and fees accrued day by day on each lot's face over the period." /></dd>
            <dt>Discount accreted</dt><dd><Fig name={`Accretion, ${name}`} value={data.accrual.accretion} formula="Discount accreted less premium amortized over the period, at each lot's yield or straight line." /></dd>
            <dt>Income collected in cash</dt><dd><Fig name={`Collected, ${name}`} value={data.accrual.collected} formula="Interest and fees received in the period, settling the receivable." /></dd>
            <dt>PIK capitalized</dt><dd><Fig name={`PIK capitalized, ${name}`} value={data.accrual.pikCapitalized} formula="PIK added to par and cost in the period, settling the PIK receivable." /></dd>
            <dt>Receivable at the end</dt><dd><strong><Fig name={`Receivable, ${name}`} value={data.accrual.receivable} formula="Interest, PIK and fee receivable at the end day." /></strong></dd>
            <dt>Income and gains</dt><dd><Fig name={`Income, ${name}`} value={data.pnl.income} formula="Interest, PIK, accretion and fees." /> and <Fig name={`Gains, ${name}`} value={data.pnl.gains} formula="Realized and unrealized gains, FX and other: P&L less income." /></dd>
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
                    <td className="num"><Fig name={`GAV, ${row.position}`} value={row.gav} formula="Fair value plus interest, PIK and fee receivable at the end day." /></td>
                    <td className="num"><Pct name={`Share of GAV, ${row.position}`} value={row.gavSharePct} formula="The position's GAV over the book's GAV at the end day." /></td>
                    <td className="num"><Fig name={`Accrued income, ${row.position}`} value={row.accruedIncome} formula="Interest, PIK and fee receivable at the end day." /></td>
                    <td className="num"><Fig name={`Income, ${row.position}`} value={row.income} formula="Interest, PIK, accretion and fees for the period." /></td>
                    <td className="num"><Fig name={`Gains, ${row.position}`} value={row.gains} formula="Realized and unrealized gains, FX and other for the period." /></td>
                    <td className="num"><Fig strong name={`P&L, ${row.position}`} value={row.pnl} formula="Income plus gains for the period." /></td>
                    <td className="num"><Text name={`Contribution, ${row.position}`} value={row.contributionBps == null ? null : row.contributionBps.toFixed(1)} formula="The position's P&L over the book's opening GAV, in basis points. The positions add up to the book's return." /></td>
                    <td className="num"><Pct name={`Return, ${row.position}`} value={row.returnPct} formula="The position's P&L over its own opening GAV; none for a position opened in the period." /></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Book</th>
                <th className="num"><Fig name={`GAV, ${name}`} value={data.gav.closing} formula={BRIDGE_FORMULAS.closing} /></th>
                <th className="num">100.00%</th>
                <th className="num"><Fig name={`Accrued income, ${name}`} value={data.gav.accruedIncome} formula="Interest, PIK and fee receivable at the end day." /></th>
                <th className="num"><Fig name={`Income, ${name}`} value={data.pnl.income} formula="Interest, PIK, accretion and fees." /></th>
                <th className="num"><Fig name={`Gains, ${name}`} value={data.pnl.gains} formula="P&L less income." /></th>
                <th className="num"><Fig name={`P&L, ${name}`} value={data.pnl.total} formula="Every position's P&L added up." /></th>
                <th className="num"><Text name={`Return, ${name}, bps`} value={data.pnl.return.periodPct == null ? null : (data.pnl.return.periodPct * 100).toFixed(1)} formula="The book's P&L over its opening GAV, in basis points." /></th>
                <th className="num"><Pct name={`Return, ${name}`} value={data.pnl.return.periodPct} formula="The book's P&L over its opening GAV." /></th>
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

export function PositionOverviewTab({ tabs, onTab, onFacility, securityId }: { tabs: PositionTabs; onTab: (key: 'build' | 'terms' | 'activity' | 'trialBalance' | 'pnl') => void; onFacility: (securityId: string) => void; securityId: string | null }) {
  const data = tabs.overview.data as PositionOverview | null;
  if (!data) return <p className="resp-note">Loading the position…</p>;
  const name = data.position;
  const accruing = data.accruing;
  return (
    <div className="acct-tab">
      <Section title={`Value and P&L, ${data.period.from} to ${data.period.to}`} aside={<More to="build" label="P&L build" onTab={onTab} />}>
        <div className="acct-tiles">
          <Tile label="GAV" sub={<>from <Fig name={`Opening GAV, ${name}`} value={data.value.openingGav} formula={BRIDGE_FORMULAS.opening} /></>}><Fig name={`GAV, ${name}`} value={data.value.gav} formula={BRIDGE_FORMULAS.closing} /></Tile>
          <Tile label="Fair value" sub={<>par <Fig name={`Par, ${name}`} value={data.value.par} formula="Face held at the end day, from the tax lots." /></>}><Fig name={`Fair value, ${name}`} value={data.value.fairValue} formula="Amortized cost plus unrealized at the end day." /></Tile>
          <Tile label="Interest receivable"><Fig name={`Interest receivable, ${name}`} value={data.value.interestReceivable} formula="Interest accrued and not yet received at the end day." /></Tile>
          <Tile label="P&L" sub={<>income <Fig name={`Income, ${name}`} value={data.pnl.income} formula="Interest, PIK, accretion and fees for the period." /></>}><span className={signed(data.pnl.total)}><Fig name={`P&L, ${name}`} value={data.pnl.total} formula="Every income and expense line of the position for the period." /></span></Tile>
          <Tile label="Return on GAV"><ReturnFigure name={name} period={data.pnl.return.periodPct} annualized={data.pnl.return.annualizedPct} /></Tile>
        </div>
        <div className="acct-split-2">
          <BridgeChart steps={data.bridge} name={name} />
          <PnlByCause rows={data.pnl.byCause} total={data.pnl.total} name={name} period={data.period} />
        </div>
        {data.differencesOnFile.length > 0 && (
          <p className="resp-note resp-error">Differs from what is on file: {data.differencesOnFile.map((row, index) => <span key={row.balance}>{index ? ', ' : ''}{row.balance} by <Fig name={`${row.balance} difference`} value={row.difference} formula="Ours less the value on file at the end day." /></span>)}. See the P&amp;L build.</p>
        )}
      </Section>
      <Section title="Accruing at" aside={<span className="acct-actions"><More to="terms" label="Accrual terms" onTab={onTab} />{securityId && <button type="button" className="acct-linkbtn" onClick={() => onFacility(securityId)}>The facility</button>}</span>}>
        <div className="acct-split-2">
          <dl className="sup-facts">
            <dt>Rate</dt><dd><strong><Text name={`Rate, ${name}`} value={accruing.rate} formula="Index fixing plus spread (floored), or the fixed rate, in force at the end day." /></strong>{!accruing.accruing && accruing.note ? <small className="acct-sub acct-neg">{accruing.note}</small> : null}</dd>
            <dt>All-in rate</dt><dd><Pct name={`All-in rate, ${name}`} value={accruing.allInRatePct} formula="Index (at least the floor) plus spread, or the fixed rate." /></dd>
            <dt>PIK rate</dt><dd><Pct name={`PIK rate, ${name}`} value={accruing.pikRatePct} formula="The rate paid in kind." /></dd>
            <dt>Day count</dt><dd><Text name={`Day count, ${name}`} value={accruing.dayCount} formula="The day count of the terms in force." /></dd>
            <dt>Terms</dt><dd><Text name={`Terms, ${name}`} value={accruing.term} formula="The contract or term the rate comes from." />{accruing.source ? <small className="acct-sub">{accruing.source}</small> : null}</dd>
            <dt>Accruing per day</dt><dd><Fig name={`Accruing per day, ${name}`} value={accruing.perDay} formula={accruing.perDayOn ? `The latest accrual stretch, ${accruing.perDayOn.from} to ${accruing.perDayOn.through} on ${formatMoney(accruing.perDayOn.face)} face: its interest and PIK over its days.` : 'Nothing accrued in the period.'} /></dd>
          </dl>
          <dl className="sup-facts">
            <dt>Accrued in the period</dt><dd><Fig name={`Accrued, ${name}`} value={accruing.accrued} formula="Every accrual stretch in the period: face x all-in rate x day-count fraction." /></dd>
            <dt>PIK accrued</dt><dd><Fig name={`PIK accrued, ${name}`} value={accruing.pikAccrued} formula="Face x PIK rate x day-count fraction, every stretch added up." /></dd>
            <dt>Discount accreted</dt><dd><Fig name={`Accreted, ${name}`} value={accruing.amortized} formula="The change in the lots' amortized cost towards face over the period." /></dd>
            <dt>Interest payments due</dt><dd><Text name={`Payments due, ${name}`} value={data.interest.due ? `${data.interest.settled} of ${data.interest.due} settled` : 'None in the period'} formula="Interest payments whose pay date fell in the period, and how many were received in full." /></dd>
            {data.interest.stillOwed > 0 && <><dt>Still owed</dt><dd><strong className="acct-neg"><Fig name={`Still owed, ${name}`} value={data.interest.stillOwed} formula="Interest accrued for payments now due and not received." /></strong></dd></>}
            {data.interest.owedBack > 0 && <><dt>Owed back</dt><dd><Fig name={`Owed back, ${name}`} value={data.interest.owedBack} formula="Interest received beyond what accrued." /></dd></>}
            <dt>Next payment</dt><dd>{data.interest.next ? <><Text name={`Next pay date, ${name}`} value={data.interest.next.payDate} formula={`The pay date of the interest for ${data.interest.next.for}.`} /> · <Fig name={`Accrued for the next payment, ${name}`} value={data.interest.next.accrued} formula="Cash interest accrued so far for the next payment." /></> : 'None in view'}</dd>
          </dl>
        </div>
      </Section>
      <Section title={`Key activity (${data.activityCount}) and trial balance`} aside={<span className="acct-actions"><More to="activity" label="Activity" onTab={onTab} /><More to="trialBalance" label={data.trialBalanceTies ? 'Trial balance' : 'Trial balance: does not balance'} onTab={onTab} /></span>}>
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
                    <td className="num"><Fig name={`Cash, ${row.description}`} value={row.cash} formula="The entry's cash lines: in positive, out negative." /></td>
                    <td className="num"><Fig name={`Cost, ${row.description}`} value={row.cost} formula="The entry's lines in the investment cost account." /></td>
                    <td className="num"><Fig name={`P&L, ${row.description}`} value={row.pnl} formula="The entry's income and expense lines." /></td>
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
                    <td className="num"><Fig name={`${row.name} opening, ${name}`} value={row.opening} formula="The position's lines in this account the day before the period: debit positive, credit negative." /></td>
                    <td className="num"><Fig strong name={`${row.name} closing, ${name}`} value={row.closing} formula="Opening plus the period's debits less credits." /></td>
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

export function FacilityOverviewTab({ tabs, onOpen, onTab }: { tabs: FacilityTabs; onOpen: (bookId: string, positionId: string) => void; onTab: (key: 'accruals' | 'terms' | 'transactions' | 'pnl' | 'balances') => void }) {
  const data = tabs.overview.data as FacilityOverview | null;
  if (!data) return <p className="resp-note">Loading the facility…</p>;
  const name = data.facility;
  const econ = data.economics;
  return (
    <div className="acct-tab">
      <Section title={`Facility economics at ${data.period.to}`} aside={<More to="terms" label="Accrual terms" onTab={onTab} />}>
        <div className="acct-tiles">
          <Tile label="Global facility" sub={econ.ourSharePct != null ? <>our share <Pct name={`Our share, ${name}`} value={econ.ourSharePct} formula="Our holders' par over the Amount on the contract in force." /></> : 'Amount not on the contract'}>
            <Fig name={`Global facility, ${name}`} value={econ.globalAmount} formula="The Amount on the contract in force: the facility as a whole, across every lender." />
          </Tile>
          <Tile label="Our par" sub={<>commitment <Fig name={`Commitment, ${name}`} value={econ.commitment} formula="Our par plus the unfunded commitment on file for each holder." /></>}><Fig name={`Our par, ${name}`} value={econ.par} formula="Face our holders hold at the end day, every book added up." /></Tile>
          <Tile label="GAV" sub={<>from <Fig name={`Opening GAV, ${name}`} value={econ.openingGav} formula={BRIDGE_FORMULAS.opening} /></>}><Fig name={`GAV, ${name}`} value={econ.gav} formula={BRIDGE_FORMULAS.closing} /></Tile>
          <Tile label="Rate in force" sub={<>
            <Text name={`Contract rate, ${name}`} value={data.contract?.rate || data.holders[0]?.rate || 'No contract on file'} formula="The contract in force's base rate and fixing plus spread, or its fixed rate; with no contract, what the largest holder accrues at." />
            {data.contract ? <> · <Text name={`Contract in force, ${name}`} value={`${data.contract.name}${data.contract.to ? `, to ${data.contract.to}` : ''}`} formula="The priced contract whose dates take in the end day." /></> : null}
          </>}>
            <Pct name={`All-in rate, ${name}`} value={data.allInRatePct} formula="The all-in rate our largest holder accrues at on the end day: index (at least the floor) plus spread, or the fixed rate." />
          </Tile>
          <Tile label="Next roll" sub={data.nextRoll ? <Text name={`Next roll, what, ${name}`} value={data.nextRoll.what} formula="The end of the contract in force, or the next contract on file to start." /> : undefined}>
            <Text name={`Next roll, ${name}`} value={data.nextRoll?.date || 'None on file'} formula="The day the contract in force ends, or the next contract starts." />
          </Tile>
          <Tile label="P&L" sub={<ReturnFigure name={name} period={data.pnl.return.periodPct} annualized={data.pnl.return.annualizedPct} />}>
            <span className={signed(data.pnl.total)}><Fig name={`P&L, ${name}`} value={data.pnl.total} formula="Every holder's income and gains on the facility for the period." /></span>
          </Tile>
        </div>
        <table className="acct-table">
          <thead><tr><th>Holder</th><th>Book</th><th className="num">Par</th><th className="num">Share</th><th>Accruing at</th><th className="num">GAV</th><th className="num">P&amp;L</th></tr></thead>
          <tbody>
            {data.holders.map((row) => (
              <tr key={`${row.bookId}|${row.positionId}`} className="acct-link" onClick={() => onOpen(row.bookId, row.positionId)}>
                <td><button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); onOpen(row.bookId, row.positionId); }}>{row.position}</button></td>
                <td>{row.book}</td>
                <td className="num"><Fig name={`Par, ${row.position} in ${row.book}`} value={row.par} formula="Face the holder holds at the end day." /></td>
                <td className="num"><Pct name={`Share, ${row.position} in ${row.book}`} value={row.sharePct} formula="The holder's par over our par." /></td>
                <td><Text name={`Rate, ${row.position} in ${row.book}`} value={row.rate} formula="The rate of the holder's latest accrual stretch." /></td>
                <td className="num"><Fig name={`GAV, ${row.position} in ${row.book}`} value={row.gav} formula="Fair value plus receivables at the end day." /></td>
                <td className="num"><Fig name={`P&L, ${row.position} in ${row.book}`} value={row.pnl} formula="The holder's income and gains on the facility for the period." /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title={`Key activity, ${data.period.from} to ${data.period.to}`} aside={<More to="transactions" label="Transactions" onTab={onTab} />}>
        {data.activityByType.length > 0 && (
          <div className="acct-chips">
            {data.activityByType.map((row) => (
              <span key={row.type} className="acct-chip"><Text name={`${row.type}, count`} value={row.count} formula={`${row.type} rows in the period, across the holders.`} /> {row.type}{row.face ? <> · face <Fig name={`${row.type}, face`} value={row.face} formula="Face moved, added up." /></> : null}</span>
            ))}
          </div>
        )}
        {data.keyActivity.length === 0 ? (
          <p className="resp-note">No draw, paydown, roll, payment or mark in this period: the facility only accrued.</p>
        ) : (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Date</th><th>Activity</th><th>Detail</th><th className="num">Face</th><th className="num">Cash</th><th className="num">P&amp;L</th><th className="num">Holders</th></tr></thead>
              <tbody>
                {data.keyActivity.map((row, index) => (
                  <tr key={`${row.date}|${row.type}|${index}`} className={row.type === 'Contract roll' ? 'acct-roll-row' : undefined}>
                    <td>{row.date}</td>
                    <td>{row.type}</td>
                    <td>{row.type === 'Contract roll' ? (
                      <>
                        <Text name={`Roll, ${row.date}`} value={row.what} formula="The contract that ended the day before and the one that started." />
                        {row.rate ? <small className="acct-sub">Rate set <Text name={`Rate set, ${row.date}`} value={row.rate} formula="The new contract's base rate and fixing plus spread, or its fixed rate." /></small> : null}
                        {row.globalChange != null ? <small className="acct-sub">{row.globalChange < 0 ? 'Global paydown' : 'Global upsize'} <Fig name={`Global change at the roll, ${row.date}`} value={Math.abs(row.globalChange)} formula="The new contract's Amount less the one it replaced: the facility as a whole, across every lender." /></small> : null}
                      </>
                    ) : row.what === row.type ? '—' : row.what}</td>
                    <td className="num">{row.face == null ? '—' : <Fig name={`Face, ${row.type} ${row.date}`} value={row.face} formula={row.type === 'Contract roll' ? "The new contract's Amount: the global facility." : 'Face moved by the entries, across the holders.'} />}</td>
                    <td className="num"><Fig name={`Cash, ${row.type} ${row.date}`} value={row.cash} formula="Cash the entries moved, across the holders: in positive, out negative." /></td>
                    <td className="num"><Fig name={`P&L, ${row.type} ${row.date}`} value={row.pnl} formula="The entries' income and expense lines." /></td>
                    <td className="num"><Text name={`Holders, ${row.type} ${row.date}`} value={row.holders} formula="How many holders the activity was booked to." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.activityLeftOut > 0 && <p className="resp-note">{data.activityLeftOut} more rows are on the Transactions tab.</p>}
      </Section>
      <Section title="P&L and accrual" aside={<More to="pnl" label="Daily P&L" onTab={onTab} />}>
        <div className="acct-split-2">
          <Bars label={`P&L by cause for ${name}`} rows={data.pnl.byCause.map((row) => ({ key: row.key, label: row.label, from: 0, to: row.amount, tone: row.amount >= 0 ? 'up' as const : 'down' as const, value: row.amount }))} />
          <dl className="sup-facts">
            <dt>Interest accrued</dt><dd><Fig name={`Accrued, ${name}`} value={data.accrual.accrued} formula="Interest accrued over the period by every holder." /></dd>
            <dt>PIK accrued</dt><dd><Fig name={`PIK accrued, ${name}`} value={data.accrual.pikAccrued} formula="PIK accrued over the period by every holder." /></dd>
            <dt>Interest received</dt><dd><Fig name={`Received, ${name}`} value={data.accrual.received} formula="Interest received over the period by every holder." /></dd>
            <dt>Receivable at the end</dt><dd><strong><Fig name={`Receivable, ${name}`} value={data.accrual.receivable} formula="Interest receivable at the end day, every holder added up." /></strong></dd>
            <dt>Accruing per day</dt><dd><Fig name={`Accruing per day, ${name}`} value={data.accrual.perDay} formula="Interest and PIK accrued in the period over its days." /></dd>
            <dt>Total P&amp;L</dt><dd><Fig name={`Total P&L, ${name}`} value={data.pnl.total} formula="Every holder's income and gains on the facility." /></dd>
          </dl>
        </div>
      </Section>
    </div>
  );
}
