'use client';

import { ChartFrame } from '@tapestrai/ui';
import { useState, type ReactNode } from 'react';
import { Bound, type DerivationRow } from '@/components/detail/DerivedValue';
import { attrBind } from '@/components/detail/InspectValue';
import { formatMoney, runAccounting, setAccountingPolicy, type FacilityTabs } from '@/lib/accounting';
import type { AccountingFacilityView } from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import { FACILITY_TAB_INFO, type FacilityTabKey } from '@tapestrai/graphql/src/lib/accounting/position-tabs';
import { contractsForList, contractWindow, FACILITY_LEDGER_PART_KEYS, FACILITY_LEDGER_PARTS, type FacilityLedgerPart } from '@tapestrai/graphql/src/lib/accounting/facility-stories';
import { Bars, bridgeFloor, bridgeRows, More, signed, Tile, type BarRow } from './OverviewViews';
import { Col, ContractForm, CouponSchedule, Fig, IssueList, Line, UnitrancheSplit, OnFile, Pct, PrincipalAndDiscount, Section, Tabs, Text, LIST_OPTIONS } from './PositionViews';
import { JournalTab, TaxLotsTab, TrialBalanceTab } from './LedgerViews';
import { ScheduleTab, type TriedPrepayment } from './ScheduleViews';
import { bRow, diffRows, entryRows, mRow, pRow, ratioRows, rollWork, sumRows, TIE_WORK, toDerivation, tRow, useFacilitySource, useWorkings, WorkingProvider, wRow } from './working';
import type { ScopedKey } from '@tapestrai/graphql/src/lib/accounting/working';

/**
 * One facility across the books that hold it, told as eight stories (docs/INVESTMENT_ACCOUNTING.md, "A
 * facility's tabs"): Overview, Global, Accruals, Schedule, Positions, Activity, P&L and Ledger. What each tab says
 * is built in packages/graphql/src/lib/accounting/facility-stories.ts and, for Global, facility-global.ts;
 * this file only draws it.
 */

type Data<K extends FacilityTabKey> = NonNullable<FacilityTabs[K]['data']>;
type Terms = Data<'accruals'>['terms'];
type ContractRow = Terms['contracts'][number];

const pctText = (value: number | null | undefined, digits = 2) => (value == null ? '—' : `${value.toFixed(digits)}%`);

export interface FacilityPanelProps {
  view: AccountingFacilityView;
  tabs: FacilityTabs;
  tab: FacilityTabKey;
  onTab: (key: FacilityTabKey) => void;
  ledgerPart: FacilityLedgerPart;
  onLedgerPart: (part: FacilityLedgerPart) => void;
  onOpen: (bookId: string, positionId: string) => void;
  onLot: (bookId: string, positionId: string, lotId: string) => void;
  /** Opens a holder's book on its Today tab, where days are locked (and entries post). */
  onLock: (bookId: string) => void;
  onChanged: () => Promise<void>;
  account: string | null;
  onAccount: (code: string | null) => void;
  /** Roll a contract in place: opens the roll on this facility with the contract ticked. */
  onRoll?: (contractId: string) => void;
  /** A prepayment tried on the Schedule tab (kept in the URL), and how to set or clear it. */
  tried: TriedPrepayment | null;
  onTry: (next: TriedPrepayment | null) => void;
}

export function FacilityPanel(props: FacilityPanelProps) {
  const { tabs, tab, onTab } = props;
  const bookOf = (positionId: string) => props.view.holders.find((holder) => holder.positionId === positionId)?.bookId;
  const openLot = (positionId: string, lotId: string) => { const bookId = bookOf(positionId); if (bookId) props.onLot(bookId, positionId, lotId); };
  const source = useFacilitySource(props.view);
  return (
    <WorkingProvider source={source}>
      <Tabs keys={Object.keys(FACILITY_TAB_INFO) as FacilityTabKey[]} labels={FACILITY_TAB_INFO} tab={tab} onTab={onTab} />
      <div className="acct-facility-tab" hidden={tab !== 'overview'}>{tabs.overview.data ? <OverviewTab {...props} data={tabs.overview.data} /> : <Loading />}</div>
      <div className="acct-facility-tab" hidden={tab !== 'global'}>{tabs.global.data ? <GlobalTab {...props} data={tabs.global.data} /> : <Loading />}</div>
      <div className="acct-facility-tab" hidden={tab !== 'accruals'}>{tabs.accruals.data ? <AccrualsTab {...props} data={tabs.accruals.data} /> : <Loading />}</div>
      <div className="acct-facility-tab" hidden={tab !== 'schedule'}>{tabs.schedule.data ? <ScheduleTab data={tabs.schedule.data} tried={props.tried} onTry={props.onTry} /> : <Loading />}</div>
      <div className="acct-facility-tab" hidden={tab !== 'positions'}>{tabs.positions.data ? <PositionsTab {...props} data={tabs.positions.data} /> : <Loading />}</div>
      <div className="acct-facility-tab" hidden={tab !== 'activity'}>{tabs.activity.data ? <ActivityTab {...props} data={tabs.activity.data} /> : <Loading what="The transactions are not read yet." />}</div>
      <div className="acct-facility-tab" hidden={tab !== 'pnl'}>{tabs.pnl.data ? <PnlTab {...props} data={tabs.pnl.data} /> : <Loading what="The holders' ledger lines are not read yet." />}</div>
      <div className="acct-facility-tab" hidden={tab !== 'ledger'}>{tabs.ledger.data ? <LedgerTab {...props} data={tabs.ledger.data} openLot={openLot} /> : <Loading what="The holders' ledger lines are not read yet." />}</div>
    </WorkingProvider>
  );
}

function Loading({ what = 'Loading the facility…' }: { what?: string }) {
  return <p className="resp-note">{what}</p>;
}

/** What keeps a story from being whole, each pointing at the tab that shows it. */
// ---------------------------------------------------------------------------------------------
// Overview

function OverviewTab({ view, data, onTab, onOpen }: FacilityPanelProps & { data: Data<'overview'> }) {
  const name = data.facility;
  const m = data.measures;
  const c = data.calc;
  const workings = useWorkings();
  const couponRows = [mRow('Par', m.par), pRow('All-in cash rate', c.allInPct), ...(c.pikPct ? [pRow('PIK rate', c.pikPct)] : []), mRow('= Annual coupon', c.annualCoupon, 'Par × (cash + PIK rate)')];
  const dailyRows = c.daily ? [mRow('Face accruing', c.daily.face, `Stretch ${c.daily.from} to ${c.daily.to}`), mRow('Accrued over the stretch', c.daily.cash), tRow('Days in the stretch', c.daily.days), mRow('= One day of accrual', c.dailyAccrual)] : [];
  const markDays = (value: string | number | null) => [wRow(workings, { kind: 'balance', balance: 'unrealized', at: 'closing' }, 'Unrealized', m.unrealized), ...dailyRows, tRow('= Unrealized loss ÷ one day of accrual', value)];
  const parRow = wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, 'Our par', m.par);
  const g = data.globalHeld;
  const globalRow = globalValueRow(view, g);
  const inForce = data.terms.inForce;
  const onContract = (code: string, attr: string, value: string | null | undefined) => inForce ? [bRow(attr, value || 'Not set', inForce.id, 'INTEREST_CONTRACT', code, attr, inForce.name, `On ${inForce.name}`)] : [tRow('Contract in force', 'None')];
  const period = `${data.period.from} to ${data.period.to}`;
  const life = data.lifecycle;
  const floor = bridgeFloor(data.bridge.steps);
  return (
    <div className="acct-tab">
      <IssueList issues={data.issues} labels={FACILITY_TAB_INFO} title={`${data.issues.length} ${data.issues.length === 1 ? 'thing' : 'things'} to resolve`} onTab={onTab} />
      <GlobalBand view={view} data={data} onTab={onTab} />
      <Section title="Lifecycle · par, terms and key dates" aside={life.daysHeld != null ? <Text name={`Life, ${name}`} value={[`${life.daysHeld} days held`, life.daysToMaturity != null ? `${life.daysToMaturity} to maturity` : null, life.elapsedPct != null ? `${life.elapsedPct.toFixed(1)}% of term elapsed` : null].filter(Boolean).join(' · ')} formula="Days from the first lot's trade date to the end day, days from the end day to maturity, and the share of the life from the first lot to maturity that has passed." rows={[tRow('First lot traded', life.openedOn), tRow('End day', data.period.to), tRow('Maturity', life.maturity), tRow('Days held', life.daysHeld), tRow('Days to maturity', life.daysToMaturity), pRow('= Days held ÷ days from first lot to maturity', life.elapsedPct)]} /> : undefined}>
        <Lifecycle data={data} />
        <div className="acct-tiles">
          <Tile label="Par" sub={m.par !== life.parOnFile && life.parOnFile != null ? <span className="acct-warn">On file <Fig name={`Par on file, ${name}`} value={life.parOnFile} formula="Funded Par Amount on file for each holder's position at the end day, added up." rows={[...c.parOnFile.map((item) => bRow(item.book, formatMoney(item.value), item.positionId, 'POSITION', 'FUNDED_PAR_AMOUNT', 'Funded Par Amount', item.position, 'Funded Par Amount on file')), mRow('= Par on file', life.parOnFile), parRow, mRow('Our par less par on file', life.parOnFile == null ? null : m.par - life.parOnFile)]} /></span> : life.parOnFile != null ? 'Ties to the par on file' : 'No par on file'}>
            <Fig name={`Par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={m.par} formula="Face our holders hold at the end day: the lots' face after PIK capitalized, purchases, paydowns and sales." />
          </Tile>
          <Tile label="Amortized cost" sub={<>Cost {life.openingPrice != null ? <Text name={`Price bought, ${name}`} value={life.openingPrice.toFixed(2)} formula="The lots' cost as bought over their face as bought, times 100." rows={[...c.lots.map((lot) => tRow(`Lot ${lot.tradeDate}`, `${formatMoney(lot.originalCost)} for ${formatMoney(lot.originalFace)}`, 'Cost and face as bought')), mRow('Cost as bought', c.lots.reduce((acc, lot) => acc + lot.originalCost, 0)), mRow('Face as bought', c.lots.reduce((acc, lot) => acc + lot.originalFace, 0)), tRow('= Cost ÷ face × 100', life.openingPrice?.toFixed(2) ?? null)]} /> : '—'} · accreted <Fig name={`Accreted, ${name}`} work={{ kind: 'balance', balance: 'amortization', at: 'closing' }} value={data.bridge.steps.find((step) => step.key === 'accreted')?.amount ?? 0} formula="Discount accreted (premium amortized negative) on the lots to the end day." /></>}>
            <Fig name={`Amortized cost, ${name}`} work={{ kind: 'balance', balance: 'amortizedCost', at: 'closing' }} value={m.amortizedCost} formula="Cost plus discount accreted, less premium amortized, at the end day." />
          </Tile>
          <Tile label="Fair value" sub={<>{m.price != null ? <Text name={`Mark, ${name}`} rows={[...ratioRows('Fair value', m.fairValue, 'Par', m.par), tRow('= Price (x 100)', m.price.toFixed(2))]} value={m.price.toFixed(2)} formula="Fair value over par, times 100." /> : '—'} · unrealized <Fig name={`Unrealized, ${name}`} work={{ kind: 'balance', balance: 'unrealized', at: 'closing' }} value={m.unrealized} formula="Fair value less amortized cost at the end day." /></>}>
            <Fig name={`Fair value, ${name}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing' }} value={m.fairValue} formula="Amortized cost plus unrealized at the end day." />
          </Tile>
          <Tile label={`Income · ${data.period.sinceOpening ? 'since opening' : period}`} sub="Interest, PIK, accretion and fees">
            <span className="acct-pos"><Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={m.income} formula="Interest, PIK, discount accreted and fees for the period, every holder added up." /></span>
          </Tile>
          <Tile label="Cash received" sub={data.period.sinceOpening ? 'Coupons and fees since opening' : 'Coupons and fees in the period'}>
            <Fig name={`Cash received, ${name}`} work={{ kind: 'cash', flow: 'received' }} value={m.cashReceived} formula="Interest and fees received in cash in the period, which settle the receivable." />
          </Tile>
          <Tile label="Yield" sub="Current yield on the mark">
            <Pct name={`Current yield, ${name}`} value={m.currentYieldPct} formula="The annual coupon at the rate in force (cash plus PIK) on par, over fair value." rows={[...couponRows, ...ratioRows('Annual coupon', c.annualCoupon, 'Fair value', m.fairValue, undefined, wRow(workings, { kind: 'balance', balance: 'fairValue', at: 'closing' }, 'Fair value', m.fairValue))]} />
          </Tile>
        </div>
      </Section>
      <Section title={`Value and income · ${data.period.sinceOpening ? 'since opening' : period}`}>
      <div className="acct-split-2">
        <Col title="Value bridge · cost to GAV" aside={<More to="positions" label="Positions" onTab={onTab} />}>
          <Bars label={`Cost to GAV for ${name}`} rows={bridgeRows(data.bridge.steps, floor)} floor={floor} />
          <p className="acct-muted acct-chart-note">
            {floor > 0 ? `The scale starts at ${formatMoney(floor)}. ` : ''}
            {data.bridge.markDaysOfCoupon != null ? <>The unrealized loss is about <Text name={`Days of coupon in the mark, ${name}`} value={data.bridge.markDaysOfCoupon} formula="The unrealized loss over one day's accrual at the rate in force." rows={markDays(data.bridge.markDaysOfCoupon)} /> days of coupon. </> : null}
            {data.bridge.check != null && Math.abs(data.bridge.check) >= 0.01 ? <>The lots differ from the ledger by <Fig name={`Lots against ledger, ${name}`} value={data.bridge.check} formula="The lots' cost plus accretion less the amortized cost the ledger holds." rows={[...c.lots.map((lot) => mRow(`Lot ${lot.tradeDate}`, lot.cost + lot.amortized, `Cost ${formatMoney(lot.cost)} + accreted ${formatMoney(lot.amortized)}`)), mRow("= The lots' amortized cost", c.lots.reduce((acc, lot) => acc + lot.cost + lot.amortized, 0)), wRow(workings, { kind: 'balance', balance: 'amortizedCost', at: 'closing', negate: true }, 'Less amortized cost in the ledger', -m.amortizedCost), mRow('= Difference', data.bridge.check)]} />.</> : 'The lots tie to the ledger.'}
          </p>
        </Col>
        <Col title="Income and cash" aside={<More to="pnl" label="P&L" onTab={onTab} />}>
          <IncomeAndCash data={data} />
        </Col>
      </div>
      </Section>
      <Section title="Returns, terms and what lies ahead" aside={<More to="accruals" label="Accruals" onTab={onTab} />}>
      <div className="acct-split-3">
        <Col title="Returns">
          <Line label="Yield at cost"><Pct name={`Yield at cost, ${name}`} value={data.returns.yieldAtCostPct} formula="The annual coupon at the rate in force on par, over amortized cost." rows={[...couponRows, ...ratioRows('Annual coupon', c.annualCoupon, 'Amortized cost', m.amortizedCost, undefined, wRow(workings, { kind: 'balance', balance: 'amortizedCost', at: 'closing' }, 'Amortized cost', m.amortizedCost))]} /></Line>
          <Line label={`Current yield${m.price != null ? ` on ${m.price.toFixed(2)} mark` : ''}`}><Pct name={`Current yield, ${name}`} value={data.returns.currentYieldPct} formula="The annual coupon at the rate in force on par, over fair value." rows={[...couponRows, ...ratioRows('Annual coupon', c.annualCoupon, 'Fair value', m.fairValue, undefined, wRow(workings, { kind: 'balance', balance: 'fairValue', at: 'closing' }, 'Fair value', m.fairValue))]} /></Line>
          <Line label="Period return"><Pct name={`Period return, ${name}`} value={data.returns.periodPct} formula="P&L for the period over opening GAV." rows={ratioRows('P&L', c.pnlTotal, c.returnBaseIsBroughtIn ? 'GAV brought in' : 'Opening GAV', c.returnBase, wRow(workings, { kind: 'pnl', group: 'total' }, 'P&L', c.pnlTotal), wRow(workings, { kind: 'balance', balance: 'gav', at: c.returnBaseIsBroughtIn ? 'broughtIn' : 'opening' }, c.returnBaseIsBroughtIn ? 'GAV brought in' : 'Opening GAV', c.returnBase))} /> · <Pct name={`Annualized, ${name}`} value={data.returns.annualizedPct} formula="The period return over the period's days, times 365." rows={[pRow('Period return', data.returns.periodPct), tRow('Days in the period', c.days), pRow('= Period return × 365 ÷ days', data.returns.annualizedPct)]} /> a year</Line>
          <Line label="Coupon days to recover the mark">{data.returns.markDaysOfCoupon != null ? <Text name={`Coupon days in the mark, ${name}`} value={`~${data.returns.markDaysOfCoupon}`} formula="The unrealized loss over one day's accrual at the rate in force." rows={markDays(data.returns.markDaysOfCoupon)} /> : <Text name={`Coupon days in the mark, ${name}`} value="No unrealized loss" formula="Fair value is at or above amortized cost." rows={[wRow(workings, { kind: 'balance', balance: 'unrealized', at: 'closing' }, 'Unrealized', m.unrealized)]} />}</Line>
          <Line label="Return since opening (IRR)" tone={data.returns.irrPct == null ? 'warn' : undefined}>{data.returns.irrPct != null ? <Pct name={`IRR, ${name}`} value={data.returns.irrPct} formula="The rate that discounts the cost at opening, every cash in and out since, and GAV at the end day to zero, on a 365-day year." rows={[...c.irrFlows.map((flow) => mRow(`${flow.date} · ${flow.what}`, flow.amount)), pRow('= The rate that discounts these to zero', data.returns.irrPct)]} /> : <Text name={`IRR, ${name}`} rows={[tRow('Why there is no IRR', data.returns.irrNote), tRow('Needs', 'The whole life: Since opening')]} value={data.returns.irrNote} formula="The return since opening needs the whole life: choose Since opening." />}</Line>
        </Col>
        <Col title="Contract terms">
          <Line label="Contracts"><Text name={`Contracts, ${name}`} value={`${data.terms.contracts}${data.terms.inForce ? ' · 1 in force' : ' · none in force'}`} formula="Priced interest contracts on the facility, and whether one covers the end day." rows={c.contracts.map((item) => tRow(item.name, item.rate || '—', `${item.from || '—'} to ${item.to || 'open'} · ${item.status}`))} /></Line>
          <Line label="Rate"><Text name={`Rate in force, ${name}`} value={data.terms.inForce?.rate || data.allInRatePct != null ? data.terms.inForce?.rate || `${data.allInRatePct}%` : null} formula="The contract in force's fixed rate, or base rate and fixing plus spread." work={{ kind: 'accrual', part: 'cash' }} /></Line>
          <Line label="PIK"><Text name={`PIK, ${name}`} value={data.terms.lastPik ? `${data.terms.lastPik.name} · ${data.terms.lastPik.from} to ${data.terms.lastPik.runsTo} · ${data.terms.lastPik.status === 'Ended' ? 'ended' : data.terms.lastPik.status.toLowerCase()}` : 'None on the contracts'} formula="The latest contract with a PIK rate or a PIK election, and the days it runs." rows={!data.terms.lastPik ? [tRow('Contracts with a PIK rate or election', 'None'), ...c.contracts.map((item) => tRow(item.name, `${item.from || '—'} to ${item.to || 'open'}`, 'No PIK on this contract'))] : [bRow('PIK rate', data.terms.lastPik.pikPct != null ? `${data.terms.lastPik.pikPct}%` : '—', data.terms.lastPik.id, 'INTEREST_CONTRACT', 'CONTRACT_PIK_RATE', 'PIK Rate', data.terms.lastPik.name), bRow('PIK election', data.terms.lastPik.election || '—', data.terms.lastPik.id, 'INTEREST_CONTRACT', 'CONTRACT_PIK_ELECTION', 'PIK Election', data.terms.lastPik.name), tRow('Runs', `${data.terms.lastPik.from} to ${data.terms.lastPik.runsTo}`)]} /></Line>
          <Line label="Day count"><Text name={`Day count, ${name}`} value={data.terms.inForce?.dayCount} formula="Day Count on the contract in force." rows={onContract('CONTRACT_DAY_COUNT', 'Day Count', inForce?.dayCount)} /></Line>
          <Line label="Frequency" tone={data.terms.inForce?.frequency ? undefined : 'warn'}><Text name={`Frequency, ${name}`} value={data.terms.inForce?.frequency || 'Not set'} formula="Frequency on the contract in force: how often interest is paid." rows={onContract('CONTRACT_PAYMENT_FREQUENCY', 'Payment Frequency', inForce?.frequency)} /></Line>
          <Line label="Currency" tone={data.terms.inForce?.currency ? undefined : 'warn'}><Text name={`Currency, ${name}`} value={data.terms.inForce?.currency || 'Not set'} formula="Currency on the contract in force, else the security's." rows={onContract('CONTRACT_CURRENCY', 'Currency', inForce?.currency)} /></Line>
          <Line label="Maturity"><Text name={`Maturity, ${name}`} value={data.terms.maturity} formula="The security's Maturity Date, else the latest lot maturity." rows={[bRow('Maturity Date', data.terms.maturity || '—', view.security.id, 'SECURITY', 'MATURITY_DATE', 'Maturity Date', view.security.name, 'On the security')]} /></Line>
        </Col>
        <Col title="Looking forward · to maturity">
          {data.forward ? (
            <>
              <Line label={`Interest to maturity${data.forward.floating ? ', at today’s rate' : ', contractual'}`}><Fig name={`Interest to maturity, ${name}`} value={data.forward.interestToMaturity} formula={`Par times the rate in force times the day-count fraction to maturity: ${data.forward.basis}.`} rows={[parRow, pRow('All-in cash rate', c.allInPct), ...(c.pikPct ? [pRow('PIK rate', c.pikPct)] : []), tRow('Day count', c.dayCount), tRow(`Fraction, ${data.period.to} to ${data.terms.maturity}`, c.yearFractionToMaturity == null ? null : c.yearFractionToMaturity.toFixed(6)), mRow('= Interest to maturity', data.forward.interestToMaturity)]} /></Line>
              <Line label={`Principal due ${data.terms.maturity}`}><Fig name={`Principal due, ${name}`} value={data.forward.principalDue} formula="Par at the end day, due at maturity unless repaid before." work={{ kind: 'balance', balance: 'par', at: 'closing' }} /></Line>
              <Line label="Pull to par if repaid at 100"><Fig name={`Pull to par, ${name}`} value={data.forward.pullToPar} formula="Par less fair value: what the mark gives back if the loan is repaid at par." rows={diffRows('Par', m.par, 'fair value', m.fairValue, parRow, wRow(workings, { kind: 'balance', balance: 'fairValue', at: 'closing', negate: true }, 'Less fair value', -m.fairValue))} /></Line>
              <Line label="Coupons remaining" tone={data.forward.couponsRemaining == null ? 'warn' : undefined}><Text name={`Coupons remaining, ${name}`} value={data.forward.couponsRemaining ?? "Can't count · no frequency"} formula="Payment dates from the end day to maturity at the payment frequency on file." rows={[tRow('Frequency', c.frequency || 'Not set'), ...c.coming.map((date) => tRow(date, 'Payment date'))]} /></Line>
            </>
          ) : <p className="resp-note">No maturity or rate on file to look forward from.</p>}
        </Col>
      </div>
      </Section>
      <Section title="Holders and key activity">
        <Col title="Holders and books">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Book</th><th className="num">Par</th><th className="num">Share of ours</th><th className="num">Share of global</th><th className="num">Fair value</th><th className="num">GAV</th></tr></thead>
              <tbody>
                {data.holders.map((row) => (
                  <tr key={`${row.bookId}|${row.positionId}`} className="acct-link" onClick={() => onOpen(row.bookId, row.positionId)}>
                    <td><button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); onOpen(row.bookId, row.positionId); }}>{row.book}</button></td>
                    <td className="num"><Fig name={`Par, ${row.book}`} work={{ kind: 'balance', balance: 'par', at: 'closing', bookId: row.bookId, positionId: row.positionId }} value={row.par} formula="Face the holder holds at the end day." /></td>
                    <td className="num"><Pct name={`Share of ours, ${row.book}`} value={row.sharePct} formula="The holder's par over our par." rows={ratioRows(`Par, ${row.book}`, row.par, 'Our par', m.par, wRow(workings, { kind: 'balance', balance: 'par', at: 'closing', bookId: row.bookId, positionId: row.positionId }, `Par, ${row.book}`, row.par), parRow)} /></td>
                    <td className="num">{g.outstanding ? <Pct name={`Share of global, ${row.book}`} value={Math.round((row.par / g.outstanding) * 1e4) / 1e2} formula={g.source === 'CONTRACT' ? "The holder's par over the Amount on the contract in force, which stands in while no global outstanding is on file." : "The holder's par over the facility's global outstanding on file."} rows={ratioRows(`Par, ${row.book}`, row.par, 'Global outstanding', g.outstanding, wRow(workings, { kind: 'balance', balance: 'par', at: 'closing', bookId: row.bookId, positionId: row.positionId }, `Par, ${row.book}`, row.par), globalRow)} /> : <Text name={`Share of global, ${row.book}`} value="Not on file" formula="No global outstanding is on file for the facility, and the contract in force states no Amount." rows={[tRow('Current Outstanding Amount', 'Not set'), tRow('Contract in force', data.terms.inForce?.name || 'None')]} />}</td>
                    <td className="num"><Fig name={`Fair value, ${row.book}`} work={{ kind: 'balance', balance: 'fairValue', at: 'closing', bookId: row.bookId, positionId: row.positionId }} value={row.fairValue} formula="The holder's amortized cost plus unrealized at the end day." /></td>
                    <td className="num"><Fig name={`GAV, ${row.book}`} work={{ kind: 'balance', balance: 'gav', at: 'closing', bookId: row.bookId, positionId: row.positionId }} value={row.gav} formula="The holder's fair value plus receivables at the end day." /></td>
                  </tr>
                ))}
                {g.outside != null && (
                  <tr className="acct-row-muted">
                    <td><button type="button" className="acct-linkbtn" onClick={() => onTab('global')}>{g.weAreAgent ? 'Held outside · we are agent' : 'Held outside'}</button></td>
                    <td className="num"><Fig name={`Held outside, ${name}`} value={g.outside} formula="The global outstanding less our par: held by lenders outside the platform." rows={diffRows('Global outstanding', g.outstanding, 'our par', m.par, globalRow, parRow)} /></td>
                    <td className="num"><Text name={`Share of ours, held outside, ${name}`} value="Not ours" formula="Held by other lenders, so not part of our par." rows={[tRow('Holder', 'Other lenders')]} /></td>
                    <td className="num"><Pct name={`Share of global, held outside, ${name}`} value={g.outsideSharePct} formula="Held outside over the global outstanding." rows={ratioRows('Held outside', g.outside, 'Global outstanding', g.outstanding, undefined, globalRow)} /></td>
                    <td className="num" colSpan={2}><Text name={`Fair value held outside, ${name}`} value="Not kept here" formula="The other lenders' holdings are not our investments, so no fair value or GAV is kept for them." rows={[tRow('Holder', 'Other lenders')]} /></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="acct-muted">{g.source === 'CONTRACT' ? 'Contract Amount ' : 'Global outstanding '}<GlobalValue view={view} g={g} name={name} />{data.nextRoll ? <> · next roll <Text name={`Next roll, ${name}`} value={`${data.nextRoll.date}, ${data.nextRoll.what}`} formula="The end of the contract in force, or the next contract on file to start." rows={c.contracts.map((item) => tRow(item.name, `${item.from || '—'} to ${item.to || 'open'}`, item.status))} /></> : null}</p>
        </Col>
        <Col title={`Key activity · ${period}`} aside={<More to="activity" label="All activity" onTab={onTab} />}>
          {data.keyActivity.length === 0 ? <p className="resp-note">Nothing but accrual in this period.</p> : (
            <table className="acct-table">
              <tbody>
                {data.keyActivity.slice(0, 8).map((row, index) => (
                  <tr key={`${row.date}|${row.type}|${index}`}>
                    <td className="acct-nowrap">{row.date}</td>
                    <td><Text name={`${row.type}, ${row.date}`} value={row.what === row.type ? row.type : `${row.type} · ${row.what}`} formula="One kind of entry on one day, added up across the holders' books; a contract roll is a contract starting." rows={[...entryRows(workings, row.entryIds), tRow('Holders', row.holders)]} /></td>
                    <td className="num">{row.face != null ? <Fig name={`Face, ${row.type} ${row.date}`} value={row.face} formula="Face moved, across the holders." rows={entryRows(workings, row.entryIds)} /> : row.cash ? <Fig name={`Cash, ${row.type} ${row.date}`} value={row.cash} formula="Cash moved, across the holders: in positive." rows={entryRows(workings, row.entryIds)} /> : row.pnl ? <>P&amp;L <Fig name={`P&L, ${row.type} ${row.date}`} value={row.pnl} formula="P&L the entry booked, across the holders: for a mark, the change in unrealized." rows={entryRows(workings, row.entryIds)} /></> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Col>
      </Section>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// Global: the facility as a whole, for every lender, and what we hold of it

type GlobalHeld = Data<'overview'>['globalHeld'];
type GlobalData = Data<'global'>;

const OUTSTANDING_NAME = 'Current Outstanding Amount';
const COMMITMENT_NAME = 'Global Commitment Amount';

/** The global figure our share is taken over, as a row that opens its sources. */
function globalValueRow(view: AccountingFacilityView, g: Pick<GlobalHeld, 'source' | 'outstanding' | 'contract'>): DerivationRow {
  const inForce = view.contracts.find((contract) => (contract.attributes.CONTRACT_LABEL || contract.name) === g.contract);
  if (g.source === 'CONTRACT' && inForce) return bRow('Amount on the contract in force', formatMoney(g.outstanding), inForce.id, 'INTEREST_CONTRACT', 'CONTRACT_AMOUNT', 'Amount', g.contract || inForce.name, 'Stands in: no global outstanding on file');
  return bRow('Global outstanding', formatMoney(g.outstanding), view.security.id, 'SECURITY', 'CURRENT_OUTSTANDING_AMOUNT', OUTSTANDING_NAME, view.security.name, 'On file for the facility');
}

/** The global outstanding (or the contract Amount standing in), bound to where it is on file. */
function GlobalValue({ view, g, name }: { view: AccountingFacilityView; g: Pick<GlobalHeld, 'source' | 'outstanding' | 'contract'>; name: string }) {
  if (g.outstanding == null) return <Text name={`Global outstanding, ${name}`} value="Not on file" formula="No Current Outstanding Amount on the facility, and the contract in force states no Amount." rows={[tRow(OUTSTANDING_NAME, 'Not set')]} />;
  const inForce = view.contracts.find((contract) => (contract.attributes.CONTRACT_LABEL || contract.name) === g.contract);
  const bind = g.source === 'CONTRACT' && inForce
    ? attrBind(inForce.id, 'INTEREST_CONTRACT', 'CONTRACT_AMOUNT', 'Amount', g.contract)
    : attrBind(view.security.id, 'SECURITY', 'CURRENT_OUTSTANDING_AMOUNT', OUTSTANDING_NAME, view.security.name);
  return <Bound bind={bind} value={String(g.outstanding)}>{formatMoney(g.outstanding)}</Bound>;
}

/** The Overview's first line: the whole facility, what we hold of it and what is held outside. */
function GlobalBand({ view, data, onTab }: { view: AccountingFacilityView; data: Data<'overview'>; onTab: (key: FacilityTabKey) => void }) {
  const g = data.globalHeld;
  const name = data.facility;
  const parRow = mRow('Our par', g.ourPar);
  const globalRow = globalValueRow(view, g);
  return (
    <p className="acct-global-band">
      <strong>Global facility</strong>{' '}
      {g.outstanding == null ? <>not on file · we hold <Fig name={`Our par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={g.ourPar} formula="Face our holders hold at the end day." /></> : (
        <>
          <GlobalValue view={view} g={g} name={name} /> {g.source === 'CONTRACT' ? 'on the contract' : 'funded'}
          {g.commitment != null ? <> of <Bound bind={attrBind(view.security.id, 'SECURITY', 'GLOBAL_COMMITMENT_AMOUNT', COMMITMENT_NAME, view.security.name)} value={String(g.commitment)}>{formatMoney(g.commitment)}</Bound> committed</> : null}
          {' · '}we hold <Fig name={`Our par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={g.ourPar} formula="Face our holders hold at the end day." />{' '}
          (<Pct name={`Our share of global, ${name}`} value={g.ourSharePct} formula="Our par over the global outstanding." rows={ratioRows('Our par', g.ourPar, 'Global outstanding', g.outstanding, parRow, globalRow)} />) in{' '}
          <Text name={`Books holding, ${name}`} value={`${g.books} ${g.books === 1 ? 'book' : 'books'}`} formula="Our books with a position in the facility." rows={data.holders.map((row) => tRow(row.book, formatMoney(row.par)))} />
          {' · '}<Fig name={`Held outside, ${name}`} value={g.outside} formula="The global outstanding less our par: held by other lenders, outside the platform." rows={diffRows('Global outstanding', g.outstanding, 'our par', g.ourPar, globalRow, parRow)} />{' '}
          (<Pct name={`Share held outside, ${name}`} value={g.outsideSharePct} formula="Held outside over the global outstanding." rows={ratioRows('Held outside', g.outside, 'Global outstanding', g.outstanding, undefined, globalRow)} />) held outside
        </>
      )}
      {g.role ? <> · we are <Bound bind={attrBind(view.security.id, 'SECURITY', 'FACILITY_ROLE', 'Facility Role', view.security.name)} value={g.role}>{g.role.charAt(0).toLowerCase() + g.role.slice(1)}</Bound></> : null}
      {' '}<More to="global" label="Global" onTab={onTab} />
    </p>
  );
}

function GlobalTab({ view, data, onTab, onOpen }: FacilityPanelProps & { data: GlobalData }) {
  const name = data.facility;
  const m = data.measures;
  const workings = useWorkings();
  const held = { source: data.source, outstanding: m.outstanding, contract: data.contract?.name ?? null };
  const globalRow = globalValueRow(view, held);
  const commitmentRow = bRow('Global commitment', formatMoney(m.commitment), view.security.id, 'SECURITY', 'GLOBAL_COMMITMENT_AMOUNT', COMMITMENT_NAME, view.security.name, 'On file for the facility');
  const parRow = wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, 'Our par', m.ourPar);
  const commitBind = attrBind(view.security.id, 'SECURITY', 'GLOBAL_COMMITMENT_AMOUNT', COMMITMENT_NAME, view.security.name);
  const ourCommitmentRows = sumRows([parRow, ...data.holders.filter((row) => row.unfunded).map((row) => bRow(`Unfunded, ${row.book}`, formatMoney(row.unfunded), row.positionId, 'POSITION', 'UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment Amount', row.position))], m.ourCommitment, '= Our commitment');
  const bars: BarRow[] = [];
  if (m.commitment != null) bars.push({ key: 'commitment', label: 'Global commitment', from: 0, to: m.commitment, tone: 'total', value: m.commitment });
  if (m.undrawn != null && m.commitment != null && m.outstanding != null) bars.push({ key: 'undrawn', label: 'Undrawn', from: m.commitment, to: m.outstanding, tone: 'muted', value: -m.undrawn });
  if (m.outstanding != null) {
    bars.push({ key: 'outstanding', label: 'Funded outstanding', from: 0, to: m.outstanding, tone: 'total', value: m.outstanding });
    let at = 0;
    for (const row of data.holders) {
      bars.push({ key: `ours:${row.positionId}`, label: row.book, from: at, to: at + row.par, tone: 'up', value: row.par, onClick: () => onOpen(row.bookId, row.positionId) });
      at += row.par;
    }
    if (data.outside) bars.push({ key: 'outside', label: data.outside.label, from: at, to: at + data.outside.par, tone: 'muted', value: data.outside.par });
  }
  const shareRows = (row: GlobalData['series'][number]) => [mRow(`Global outstanding on ${row.date}`, row.global), mRow(`Our par on ${row.date}`, row.ours, 'Par at the end day less our face moves after this day'), pRow('= Our par ÷ global outstanding', row.sharePct)];
  return (
    <div className="acct-tab">
      <IssueList issues={data.issues} labels={FACILITY_TAB_INFO} title={`${data.issues.length} ${data.issues.length === 1 ? 'thing' : 'things'} to resolve`} />
      <Section title={`Global to held · at ${data.asOf}`} aside={data.role ? <>We are <Bound bind={attrBind(view.security.id, 'SECURITY', 'FACILITY_ROLE', 'Facility Role', view.security.name)} value={data.role.label}>{data.role.label.toLowerCase()}</Bound>{data.role.from ? ` since ${data.role.from}` : ''}</> : <Text name={`Our role, ${name}`} value="Role not on file" formula="Facility Role is not set: lender, administrative agent, or both." rows={[tRow('Facility Role', 'Not set')]} />}>
        <div className="acct-tiles">
          <Tile label="Global commitment" sub={data.valuesFrom.commitment ? `On file from ${data.valuesFrom.commitment}` : 'Funded plus undrawn'}>
            {m.commitment != null ? <Bound bind={commitBind} value={String(m.commitment)}>{formatMoney(m.commitment)}</Bound> : <Text name={`Global commitment, ${name}`} value="Not on file" formula="No Global Commitment Amount on the facility." rows={[tRow(COMMITMENT_NAME, 'Not set')]} />}
          </Tile>
          <Tile label={data.source === 'CONTRACT' ? 'Global · contract Amount' : 'Funded outstanding'} sub={data.source === 'CONTRACT' ? 'No outstanding on file' : data.valuesFrom.outstanding ? `On file from ${data.valuesFrom.outstanding}` : 'Across every lender'}>
            <GlobalValue view={view} g={held} name={name} />
          </Tile>
          <Tile label="Undrawn" sub="Commitment less funded">
            <Fig name={`Undrawn, ${name}`} value={m.undrawn} formula="The global commitment less the funded outstanding." rows={diffRows('Global commitment', m.commitment, 'funded outstanding', m.outstanding, commitmentRow, globalRow)} />
          </Tile>
          <Tile label="Ours" sub={<><Pct name={`Our share of global, ${name}`} value={m.ourSharePct} formula="Our par over the global outstanding." rows={ratioRows('Our par', m.ourPar, 'Global outstanding', m.outstanding, parRow, globalRow)} /> of the outstanding · committed <Fig name={`Our commitment, ${name}`} value={m.ourCommitment} formula="Our par plus each holder's unfunded commitment on file." rows={ourCommitmentRows} /></>}>
            <Fig name={`Our par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={m.ourPar} formula="Face our holders hold at the end day, as on the Positions tab." />
          </Tile>
          <Tile label="Held outside" sub={<><Pct name={`Share held outside, ${name}`} value={m.outsideSharePct} formula="Held outside over the global outstanding." rows={ratioRows('Held outside', m.outside, 'Global outstanding', m.outstanding, undefined, globalRow)} /> by other lenders</>}>
            <Fig name={`Held outside, ${name}`} value={m.outside} formula="The global outstanding less our par: held by other lenders, outside the platform." rows={diffRows('Global outstanding', m.outstanding, 'our par', m.ourPar, globalRow, parRow)} />
          </Tile>
        </div>
        {bars.length ? (
          <>
            <Bars label={`Global to held for ${name}`} rows={bars} />
            <p className="acct-muted acct-chart-note">Our books and the other lenders add up to the funded outstanding. Select one of our books to open its position.</p>
          </>
        ) : <p className="resp-note">Set Current Outstanding Amount and Global Commitment Amount on the facility to draw the whole facility against what we hold.</p>}
      </Section>
      <Section title="Who holds it">
        <div className="acct-split-2">
          <Col title="Holders of the funded outstanding">
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th>Holder</th><th className="num">Funded par</th><th className="num">Unfunded</th><th className="num">Commitment</th><th className="num">Share of global</th><th className="num">Share of ours</th></tr></thead>
                <tbody>
                  {data.holders.map((row) => (
                    <tr key={`${row.bookId}|${row.positionId}`} className="acct-link" onClick={() => onOpen(row.bookId, row.positionId)}>
                      <td><button type="button" className="acct-linkbtn" onClick={(event) => { event.stopPropagation(); onOpen(row.bookId, row.positionId); }}>{row.book}</button></td>
                      <td className="num"><Fig name={`Par, ${row.book}`} work={{ kind: 'balance', balance: 'par', at: 'closing', bookId: row.bookId, positionId: row.positionId }} value={row.par} formula="Face the holder holds at the end day." /></td>
                      <td className="num"><OnFile positionId={row.positionId} positionName={row.position} code="UNFUNDED_COMMITMENT_AMOUNT" name="Unfunded Commitment Amount" value={row.unfunded} /></td>
                      <td className="num"><Fig name={`Commitment, ${row.book}`} value={row.par + (row.unfunded || 0)} formula="Funded par plus the unfunded commitment on file." rows={sumRows([wRow(workings, { kind: 'balance', balance: 'par', at: 'closing', bookId: row.bookId, positionId: row.positionId }, `Par, ${row.book}`, row.par), bRow(`Unfunded, ${row.book}`, formatMoney(row.unfunded), row.positionId, 'POSITION', 'UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment Amount', row.position)], row.par + (row.unfunded || 0), '= Commitment')} /></td>
                      <td className="num"><Pct name={`Share of global, ${row.book}`} value={row.sharePct} formula="The holder's par over the global outstanding." rows={ratioRows(`Par, ${row.book}`, row.par, 'Global outstanding', m.outstanding, undefined, globalRow)} /></td>
                      <td className="num"><Pct name={`Share of ours, ${row.book}`} value={row.shareOfOursPct} formula="The holder's par over our par." rows={ratioRows(`Par, ${row.book}`, row.par, 'Our par', m.ourPar, undefined, parRow)} /></td>
                    </tr>
                  ))}
                  {data.outside ? (
                    <tr className="acct-row-muted">
                      <td><Text name={`${data.outside.label}, ${name}`} value={data.outside.label} formula={data.weAreAgent ? 'Lenders outside the platform whose holdings we administer as agent but do not own.' : 'Lenders outside the platform: the rest of the facility.'} rows={[tRow('Named lenders', 'With the lender register, a later step')]} /></td>
                      <td className="num"><Fig name={`Held outside, ${name}`} value={data.outside.par} formula="The global outstanding less our par." rows={diffRows('Global outstanding', m.outstanding, 'our par', m.ourPar, globalRow, parRow)} /></td>
                      <td className="num"><Fig name={`Undrawn held outside, ${name}`} value={data.outside.commitment != null ? data.outside.commitment - data.outside.par : null} formula="The other lenders' commitment less what they have funded." rows={diffRows('Commitment held outside', data.outside.commitment, 'held outside', data.outside.par)} /></td>
                      <td className="num"><Fig name={`Commitment held outside, ${name}`} value={data.outside.commitment} formula="The global commitment less our commitment." rows={diffRows('Global commitment', m.commitment, 'our commitment', m.ourCommitment, commitmentRow)} /></td>
                      <td className="num"><Pct name={`Share held outside, ${name}`} value={data.outside.sharePct} formula="Held outside over the global outstanding." rows={ratioRows('Held outside', data.outside.par, 'Global outstanding', m.outstanding, undefined, globalRow)} /></td>
                      <td className="num"><Text name={`Share of ours, held outside, ${name}`} value="Not ours" formula="Held by other lenders, so not part of our par." rows={[tRow('Holder', data.outside.label)]} /></td>
                    </tr>
                  ) : null}
                </tbody>
                <tfoot>
                  <tr>
                    <th>Global</th>
                    <th className="num"><GlobalValue view={view} g={held} name={name} /></th>
                    <th className="num"><Fig name={`Undrawn, ${name}`} value={m.undrawn} formula="The global commitment less the funded outstanding." rows={diffRows('Global commitment', m.commitment, 'funded outstanding', m.outstanding, commitmentRow, globalRow)} /></th>
                    <th className="num">{m.commitment != null ? <Bound bind={commitBind} value={String(m.commitment)}>{formatMoney(m.commitment)}</Bound> : <Text name={`Global commitment, ${name}`} value="Not on file" formula="No Global Commitment Amount on the facility." rows={[tRow(COMMITMENT_NAME, 'Not set')]} />}</th>
                    <th className="num"><Pct name={`Global, ${name}`} value={m.outstanding ? 100 : null} formula="Our books and the other lenders add up to the whole." rows={sumRows([['Our par', m.ourPar], ['Held outside', m.outside]], m.outstanding, '= Global outstanding')} /></th>
                    <th className="num"><Pct name={`Ours, ${name}`} value={m.ourPar ? 100 : null} formula="Our books add up to our par." rows={sumRows([...data.holders.map((row): [string, number] => [`Par, ${row.book}`, row.par])], m.ourPar, '= Our par')} /></th>
                  </tr>
                </tfoot>
              </table>
            </div>
          </Col>
          <Col title="Checks">
            {data.checks.map((check) => (
              <Line key={check.key} label={check.label} tone={check.ok === false ? 'warn' : undefined}>
                <Text name={check.label} value={check.ok == null ? 'Not on file' : check.ok ? 'Holds' : 'Does not hold'} formula={check.detail} rows={[tRow('Check', check.label), tRow('Figures', check.detail)]} />
              </Line>
            ))}
            <p className="acct-muted">Named outside lenders and each global event allocated to our books come next, from the agent&apos;s register and notices.</p>
          </Col>
        </div>
      </Section>
      <Section title={`Our share over time · ${data.period.from} to ${data.period.to}`} aside={data.shareRange ? <Text name={`Share range, ${name}`} value={data.shareRange.low === data.shareRange.high ? `Steady at ${data.shareRange.low.toFixed(2)}%` : `${data.shareRange.low.toFixed(2)}% to ${data.shareRange.high.toFixed(2)}%`} formula="The lowest and highest of our share over the days read." rows={data.series.map((row) => pRow(row.date, row.sharePct))} /> : undefined}>
        {data.series.some((row) => row.global != null) ? (
          <div className="acct-split-2">
            <Col title="Global outstanding against ours">
              <ShareChart data={data} />
            </Col>
            <Col title="By day">
              <div className="acct-tablewrap acct-scroll">
                <table className="acct-table">
                  <thead><tr><th>Day</th><th className="num">Global</th><th className="num">Ours</th><th className="num">Share</th><th>What moved</th></tr></thead>
                  <tbody>
                    {[...data.series].reverse().map((row) => (
                      <tr key={row.date}>
                        <td className="acct-nowrap">{row.date}</td>
                        <td className="num"><Fig name={`Global outstanding, ${row.date}`} value={row.global} formula="The global outstanding on file on the day, as known on the Knowledge date." rows={[bRow(`Global outstanding on ${row.date}`, formatMoney(row.global), view.security.id, 'SECURITY', 'CURRENT_OUTSTANDING_AMOUNT', OUTSTANDING_NAME, view.security.name)]} /></td>
                        <td className="num"><Fig name={`Our par, ${row.date}`} value={row.ours} formula="Our par at the end day less our face moves after this day." rows={[parRow, mRow('Less face moves after the day', row.ours - m.ourPar), mRow(`= Our par on ${row.date}`, row.ours)]} /></td>
                        <td className="num"><Pct name={`Our share, ${row.date}`} value={row.sharePct} formula="Our par over the global outstanding on the day." rows={shareRows(row)} /></td>
                        <td><Text name={`What moved, ${row.date}`} value={row.what || '—'} formula="The global outstanding against the day read before, and our face moves on the day." rows={shareRows(row)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Col>
          </div>
        ) : <p className="resp-note">No global outstanding on file in the period, so our share cannot be drawn over time.</p>}
      </Section>
    </div>
  );
}

/** The global outstanding and our par as steps over the period, drawn at the size shown. */
function ShareChart({ data }: { data: GlobalData }) {
  const points = data.series.filter((row) => row.global != null);
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
  return (
    <ChartFrame label={`Global outstanding against our par for ${data.facility}`} min={200} max={280}>
      {({ width, height }) => {
        const left = 12;
        const right = 12;
        const top = 22;
        const bottom = 24;
        const start = day(data.period.from);
        const end = Math.max(start + 86400000, day(data.period.to));
        const peak = Math.max(1, ...points.map((row) => row.global || 0));
        const x = (date: string) => left + ((day(date) - start) / (end - start)) * (width - left - right);
        const y = (value: number) => top + (height - top - bottom) * (1 - value / peak);
        const steps = (pick: (row: (typeof points)[number]) => number) => points.map((row, index) => (index ? `H${x(row.date)} V${y(pick(row))}` : `M${x(row.date)} ${y(pick(row))}`)).join(' ') + ` H${x(data.period.to)}`;
        const last = points[points.length - 1];
        return (
          <>
            <line className="acct-chart-grid" x1={left} x2={width - right} y1={y(0)} y2={y(0)} />
            <path className="acct-share-global" d={steps((row) => row.global || 0)} />
            <path className="acct-share-ours" d={steps((row) => row.ours)} />
            {points.map((row) => (
              <g key={row.date}>
                <title>{`${row.date}: global ${formatMoney(row.global)}, ours ${formatMoney(row.ours)} (${row.sharePct?.toFixed(2) ?? '—'}%)`}</title>
                <circle className="acct-share-dot" cx={x(row.date)} cy={y(row.ours)} r={3} />
              </g>
            ))}
            {last && <text className="acct-chart-value acct-life-text" x={width - right} y={Math.max(14, y(last.global || 0) - 6)} textAnchor="end">{`Global ${formatMoney(last.global)}`}</text>}
            {last && <text className="acct-chart-value acct-life-text" x={width - right} y={Math.min(height - bottom - 4, y(last.ours) + 16)} textAnchor="end">{`Ours ${formatMoney(last.ours)} · ${last.sharePct?.toFixed(2) ?? '—'}%`}</text>}
            <text className="acct-chart-label" x={left} y={height - 6}>{data.period.from}</text>
            <text className="acct-chart-label" x={width - right} y={height - 6} textAnchor="end">{data.period.to}</text>
          </>
        );
      }}
    </ChartFrame>
  );
}

function IncomeAndCash({ data }: { data: Data<'overview'> }) {
  const name = data.facility;
  const ic = data.incomeAndCash;
  return (
    <>
      <Line label="Interest accrued"><Fig name={`Interest accrued, ${name}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }} value={ic.interestAccrued} formula="Interest accrued in the period, every holder added up." /></Line>
      <Line label="PIK accrued"><Fig name={`PIK accrued, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'accrued' }} value={ic.pikAccrued} formula="PIK accrued in the period, every holder added up." /></Line>
      <Line label="Discount accreted"><Fig name={`Accreted, ${name}`} work={{ kind: 'pnl', group: 'amortization' }} value={ic.accreted} formula="Discount accreted less premium amortized in the period." /></Line>
      {ic.feesAccrued ? <Line label="Fees accrued"><Fig name={`Fees, ${name}`} work={{ kind: 'balance', balance: 'feeReceivable', at: 'accrued' }} value={ic.feesAccrued} formula="Unfunded and other fees accrued in the period." /></Line> : null}
      <Line label="Total income" tone="strong"><Fig name={`Income, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={ic.income} formula="Interest, PIK, accretion and fees for the period." /></Line>
      <Line label="Cash received"><Fig name={`Cash received, ${name}`} work={{ kind: 'cash', flow: 'received' }} value={ic.cashReceived} formula="Interest and fees received in cash in the period." /></Line>
      <Line label="PIK capitalized to par"><Fig name={`PIK capitalized, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'received', negate: true }} value={ic.pikCapitalized} formula="PIK receivable moved into par and cost in the period." /></Line>
      <Line label="Receivable"><Fig name={`Receivable at opening, ${name}`} work={{ kind: 'balance', balance: 'interestAndPik', at: 'opening' }} value={ic.receivableOpening} formula="Interest and PIK receivable the day before the period." /> → <Fig name={`Receivable at closing, ${name}`} work={{ kind: 'balance', balance: 'interestAndPik', at: 'closing' }} value={ic.receivableClosing} formula="Interest and PIK receivable at the end day." /></Line>
      <Line label="Next coupon" tone={ic.nextCoupon && !ic.nextCouponAssumed ? undefined : 'warn'}><Text name={`Next coupon, ${name}`} value={ic.nextCoupon ? `${ic.nextCoupon}${ic.nextCouponAssumed ? ' · assumed quarterly' : ''}` : 'No payment schedule on file'} formula="The next pay date of the accrual stretches, else the next payment date at the frequency on file counted back from maturity." rows={[tRow('Next pay date', ic.nextCoupon), tRow('From', ic.nextCouponAssumed ? 'Calendar quarter ends: no frequency on file' : 'The accrual stretches or the frequency on file')]} /></Line>
    </>
  );
}

/** Years along the bottom, our par and the par on file as a band to the end day, and each contract as a bar. */
function Lifecycle({ data }: { data: Data<'overview'> }) {
  const life = data.lifecycle;
  const start = life.openedOn || data.period.from;
  const end = life.maturity && life.maturity > data.period.to ? life.maturity : data.period.to;
  // Years of rolls would make a tall chart: draw a window around the one in force (all are on Accruals).
  const drawn = contractWindow(life.contracts.filter((item) => item.from));
  const contracts = drawn.shown;
  const rowHeight = 22;
  const height = 64 + contracts.length * rowHeight + 28;
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
  return (
    <>
    {drawn.earlier + drawn.later > 0 && <p className="acct-muted">Drawn: the {contracts.length} contracts around the one in force, of {contracts.length + drawn.earlier + drawn.later}; Accruals lists them all.</p>}
    <ChartFrame label={`Lifecycle of ${data.facility}`} height={height}>
      {({ width }) => {
        const left = 12;
        const right = 12;
        const x = (date: string) => left + ((day(date) - day(start)) / Math.max(1, day(end) - day(start))) * (width - left - right);
        const today = x(data.period.to);
        const years: string[] = [];
        for (let year = Number(start.slice(0, 4)) + 1; year <= Number(end.slice(0, 4)); year += 1) years.push(`${year}-01-01`);
        const label = (text: string, max: number) => (text.length * 6.6 > max ? `${text.slice(0, Math.max(4, Math.floor(max / 6.6) - 1))}…` : text);
        return (
          <>
            {years.map((year) => (
              <g key={year}>
                <line className="acct-chart-grid" x1={x(year)} x2={x(year)} y1={14} y2={height - 18} />
                <text className="acct-chart-label" x={x(year)} y={height - 4} textAnchor="middle">{year.slice(0, 4)}</text>
              </g>
            ))}
            <rect className="acct-life-held" x={x(start)} y={20} width={Math.max(2, today - x(start))} height={30} rx={2} />
            <text className="acct-chart-value acct-life-text" x={today - x(start) > 330 ? x(start) + 6 : today + 6} y={39}>{`${formatMoney(life.par)} ours${life.parOnFile != null && life.parOnFile !== life.par ? ` · ${formatMoney(life.parOnFile)} on file` : ''}`}</text>
            {life.maturity && life.maturity > data.period.to && <rect className="acct-life-ahead" x={today} y={20} width={Math.max(2, x(life.maturity) - today)} height={30} rx={2} />}
            {contracts.map((item, index) => {
              const y = 60 + index * rowHeight;
              const a = x(item.from! < start ? start : item.from!);
              const b = x(item.to && item.to < end ? item.to : end);
              return (
                <g key={`${item.name}|${index}`}>
                  <title>{`${item.name}: ${item.rate}, ${item.from} to ${item.to || 'maturity'}`}</title>
                  <rect className={`acct-life-contract${item.pik ? ' is-pik' : ''}${item.status === 'In force' ? ' is-on' : ''}`} x={a} y={y} width={Math.max(3, b - a)} height={rowHeight - 6} rx={2} />
                  <text className="acct-chart-label acct-life-text" x={Math.min(a + 6, width - 160)} y={y + rowHeight - 10}>{label(`${item.name} · ${item.rate}${item.openEnded ? ' · no end date' : ''}`, Math.max(140, width - a - 20))}</text>
                </g>
              );
            })}
            <line className="acct-life-today" x1={today} x2={today} y1={10} y2={height - 18} />
            <text className="acct-chart-value acct-life-text" x={Math.min(today + 4, width - 120)} y={12}>{`Today ${data.period.to}`}</text>
            {life.maturity && <text className="acct-chart-label" x={x(end) - 2} y={12} textAnchor="end">{`Maturity ${life.maturity}`}</text>}
          </>
        );
      }}
    </ChartFrame>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Accruals

function AccrualsTab({ view, data, onChanged, onOpen, onRoll }: FacilityPanelProps & { data: Data<'accruals'> }) {
  const name = data.facility;
  const roll = data.receivableRoll;
  const calc = data.calculation;
  const st = data.latestStretch;
  const workings = useWorkings();
  const dailyOf = (row: { component: string; daily: number | null }) => st ? [mRow(row.component === 'PIK' ? 'PIK over the latest stretch' : 'Coupon over the latest stretch', row.component === 'PIK' ? st.pik : st.cash, `${st.from} to ${st.to} on ${formatMoney(st.face)}`), tRow('Days in the stretch', st.days), mRow('= One day', row.daily)] : undefined;
  const dayMove = (date: string) => (workings ? workings.valueOf({ kind: 'lines', label: '', balance: 'interestReceivable', from: date, to: date }) : null);
  return (
    <div className="acct-tab">
      <IssueList issues={data.issues} labels={FACILITY_TAB_INFO} title={`${data.issues.length} term ${data.issues.length === 1 ? 'issue affects' : 'issues affect'} this accrual`} />
      <Section title="Terms in play and interest contracts" aside={data.rateEngineOn ? <Text name={`Rate engine on ${data.rateEngineOn.date}`} value={`Rate engine on ${data.rateEngineOn.date}: ${data.rateEngineOn.contract}`} formula="The contract whose days take in the end day: the one every holder accrues on now." rows={data.rateEngineOn ? [tRow('End day', data.rateEngineOn.date), tRow('Contract', data.rateEngineOn.contract), tRow('Rate', data.rateEngineOn.rate)] : undefined} /> : undefined}>
        <TermsTimeline data={data} />
        <Contracts view={view} data={data} onChanged={onChanged} onRoll={onRoll} />
      </Section>
      <Section title={`What's accruing and the receivable · ${data.period.from} to ${data.period.to}`}>
      <div className="acct-split-2">
        <Col title="What's accruing">
          <table className="acct-table">
            <thead><tr><th>Component</th><th>Driven by</th><th className="num">Daily</th><th className="num">Period</th><th>Status</th></tr></thead>
            <tbody>
              {data.components.map((row) => (
                <tr key={row.component}>
                  <td><strong>{row.component}</strong></td>
                  <td><Text name={`${row.component}, driven by`} value={row.drivenBy} formula="The terms or balances this component accrues on." work={COMPONENT_WORK[row.component]} /></td>
                  <td className="num">{row.daily == null ? '—' : <Fig name={`${row.component}, daily`} value={row.daily} formula="One day of the latest accrual stretch: its amount over its days." rows={dailyOf(row)} />}</td>
                  <td className="num"><Fig name={`${row.component}, period`} work={COMPONENT_WORK[row.component]} value={row.period} formula="Accrued in the period, every holder added up." /></td>
                  <td><Text name={`${row.component}, status`} value={row.status} formula="Whether the component accrued in the period." rows={[mRow('Accrued in the period', row.period)]} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th colSpan={3}>Total accrual</th><th className="num"><Fig name={`Total accrual, ${name}`} work={{ kind: 'pnl', group: 'income' }} value={data.totalAccrual} formula="Interest, PIK, accretion and fees accrued in the period." /></th><th></th></tr></tfoot>
          </table>
          {calc && (
            <div className="acct-calc">
              <span className="acct-muted">How the coupon is calculated</span>
              <strong><Text name={`Coupon calculation, ${name}`} value={`${formatMoney(calc.face)} × ${pctText(calc.ratePct)} × ${calc.fraction != null ? calc.fraction.toFixed(6) : '?'} = ${formatMoney(calc.amount)}`} formula={`Face times the all-in rate times the day-count fraction (${calc.dayCount}) for ${calc.days} days, ${calc.from} to ${calc.through}, on ${calc.contract}.`} rows={[mRow('Face', calc.face), pRow('All-in rate', calc.ratePct), tRow('Day count', calc.dayCount), tRow('Days', calc.days, `${calc.from} to ${calc.through}`), tRow('Day-count fraction', calc.fraction == null ? null : calc.fraction.toFixed(8)), mRow('= Coupon', calc.amount), tRow('Terms', calc.contract)]} work={{ kind: 'accrual', part: 'cash' }} /></strong>
              <span className="acct-muted">{calc.dayCount} · {calc.from} to {calc.through} · {calc.days} days · {calc.contract}</span>
            </div>
          )}
        </Col>
        <Col title="Interest receivable roll-forward">
          <Line label={`Opening receivable, ${data.period.from}`}><Fig name={`Opening receivable, ${name}`} work={{ kind: 'balance', balance: 'interestAndPik', at: 'opening' }} value={roll.opening} formula="Interest and PIK receivable the day before the period." /></Line>
          <Line label="+ Interest accrued"><Fig name={`Interest accrued, ${name}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }} value={roll.interestAccrued} formula="Interest accrued in the period." /></Line>
          <Line label="+ PIK accrued"><Fig name={`PIK accrued, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'accrued' }} value={roll.pikAccrued} formula="PIK accrued in the period." /></Line>
          <Line label="− Cash received"><Fig name={`Cash received, ${name}`} work={{ kind: 'cash', flow: 'received' }} value={roll.cashReceived} formula="Interest received in cash in the period." /></Line>
          <Line label="− PIK capitalized to par"><Fig name={`PIK capitalized, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'received', negate: true }} value={roll.pikCapitalized} formula="PIK receivable moved into par in the period." /></Line>
          <Line label="± Other"><Fig name={`Other, ${name}`} value={roll.other} formula="Interest bought or sold with a trade, opening balances and other entries on the receivable." work={{ kind: 'balance', balance: 'interestAndPik', at: 'closing', notCauses: ['INTEREST_INCOME', 'PIK_INCOME', 'INTEREST_RECEIVED', 'PIK_CAPITALIZED', 'INTEREST', 'PIK', 'OPENING'] }} rows={[mRow('Closing receivable', roll.closing), mRow('Less opening', -roll.opening), mRow('Less interest accrued', -roll.interestAccrued), mRow('Less PIK accrued', -roll.pikAccrued), mRow('Add back cash received', roll.cashReceived), mRow('Add back PIK capitalized', roll.pikCapitalized), mRow('= Other', roll.other)]} /></Line>
          <Line label={`Closing receivable, ${data.period.to}`} tone="strong"><Fig name={`Closing receivable, ${name}`} work={{ kind: 'balance', balance: 'interestAndPik', at: 'closing' }} value={roll.closing} formula="Opening plus accrued less received and capitalized, plus other." /></Line>
          <Line label="In the ledger, posted only" tone={roll.posted != null && Math.abs(roll.posted - roll.closing) >= 0.01 ? 'warn' : undefined}>{roll.posted == null ? '—' : <Fig name={`Receivable posted, ${name}`} value={roll.posted} formula="The interest receivable account from posted lines only: it catches up when the days are locked." rows={roll.posted == null ? undefined : diffRows('Closing receivable, computed and posted', roll.closing, 'posted only', roll.posted)} />}</Line>
          <Line label="Implied days at today's rate"><Text name={`Implied days, ${name}`} value={roll.impliedDays != null ? roll.impliedDays.toFixed(2) : null} formula="Interest receivable over one day's accrual at the rate in force." rows={[wRow(workings, { kind: 'balance', balance: 'interestReceivable', at: 'closing' }, 'Interest receivable', workings ? workings.valueOf({ kind: 'balance', balance: 'interestReceivable', at: 'closing' }) : null), mRow('One day of accrual', roll.dailyAccrual), tRow('= Receivable ÷ one day', roll.impliedDays != null ? roll.impliedDays.toFixed(2) : null)]} /></Line>
          <Line label="Next coupon" tone={roll.nextCoupon && !roll.nextCouponAssumed ? undefined : 'warn'}><Text name={`Next coupon, ${name}`} value={roll.nextCoupon ? `${roll.nextCoupon}${roll.nextCouponAssumed ? ' · assumed quarterly' : ''}` : "Can't derive · no schedule"} formula="The next pay date of the accrual stretches, else the frequency on file counted back from maturity." rows={[tRow('Next pay date', roll.nextCoupon), tRow('From', roll.nextCouponAssumed ? 'Calendar quarter ends: no frequency on file' : 'The accrual stretches or the frequency on file')]} /></Line>
        </Col>
      </div>
      <Col title="By holder">
          <table className="acct-table">
            <thead><tr><th>Book</th><th className="num">Par</th><th>Rate</th><th>Coupon on file</th><th className="num">Accrued</th><th className="num">Receivable</th></tr></thead>
            <tbody>
              {data.byHolder.map((row) => { const on = data.terms.holdersAccrueOn.find((item) => item.book === row.book); return (
                <tr key={`${row.bookId}|${row.positionId}`} className="acct-link" onClick={() => onOpen(row.bookId, row.positionId)}>
                  <td>{row.book}</td>
                  <td className="num"><Fig name={`Par, ${row.book}`} work={{ kind: 'balance', balance: 'par', at: 'closing', bookId: row.bookId, positionId: row.positionId }} value={row.par} formula="The holder's face at the end day." /></td>
                  <td><Text name={`Rate, ${row.book}`} value={row.rate} formula="The holder's latest accrual stretch." work={{ kind: 'accrual', part: 'cash', bookId: row.bookId, positionId: row.positionId }} />{on && !on.accruing ? <small className="acct-sub acct-neg">Not accruing: {on.note}</small> : on?.source ? <small className="acct-sub">{on.source}</small> : null}{on?.piece ? <small className="acct-sub"><Bound bind={attrBind(row.positionId, 'POSITION', 'POSITION_AAL_PIECE', 'Unitranche Piece', row.book)} value={on.piece}>{on.piece}</Bound></small> : null}</td>
                  <td>{row.couponOnFile ? <Bound bind={attrBind(row.positionId, 'POSITION', 'POSITION_COUPON', 'Position Coupon', row.book)} value={row.couponOnFile}>{row.couponOnFile}</Bound> : '—'}</td>
                  <td className="num"><Fig name={`Accrued, ${row.book}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'accrued', bookId: row.bookId, positionId: row.positionId }} value={row.accrued} formula="The holder's interest accrued in the period." /></td>
                  <td className="num"><Fig name={`Receivable, ${row.book}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'closing', bookId: row.bookId, positionId: row.positionId }} value={row.receivable} formula="The holder's interest receivable at the end day." /></td>
                </tr>
              ); })}
            </tbody>
          </table>
      </Col>
      </Section>
      <Section title="Daily accrual detail" aside={data.dailyLeftOut ? <span>{data.dailyLeftOut} earlier days not shown</span> : undefined}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>Contract</th><th className="num">Par</th><th className="num">Rate</th><th className="num">Coupon</th><th className="num">PIK</th><th className="num">Accretion</th><th className="num">Period to date</th><th className="num">Receivable</th><th>Journal</th></tr></thead>
            <tbody>
              {data.daily.length === 0 && <tr><td colSpan={10} className="resp-note">No accrual lines in this period.</td></tr>}
              {data.daily.map((row) => (
                <tr key={row.date} className={row.event ? 'acct-roll-row' : undefined}>
                  <td className="acct-nowrap">{row.date}</td>
                  <td>{row.contract || '—'}{row.event ? <small className="acct-sub">{row.event}</small> : null}</td>
                  <td className="num">{row.face == null ? '—' : <Fig name={`Par, ${row.date}`} value={row.face} formula="The face of the stretch the day fell in." work={{ kind: 'lines', label: `Interest income, ${row.date}`, causes: ['INTEREST_INCOME'], pnl: true, from: row.date, to: row.date }} />}</td>
                  <td className="num">{row.ratePct == null ? '—' : <Pct name={`Rate, ${row.date}`} value={row.ratePct} formula="The all-in rate of the stretch the day fell in." work={{ kind: 'lines', label: `Interest income, ${row.date}`, causes: ['INTEREST_INCOME'], pnl: true, from: row.date, to: row.date }} />}</td>
                  <td className="num"><Fig name={`Coupon, ${row.date}`} work={{ kind: 'lines', label: `Interest income, ${row.date}`, causes: ['INTEREST_INCOME'], pnl: true, from: row.date, to: row.date }} value={row.coupon} formula="Interest income lines for the day, every holder." /></td>
                  <td className="num"><Fig name={`PIK, ${row.date}`} work={{ kind: 'lines', label: `PIK income, ${row.date}`, causes: ['PIK_INCOME'], pnl: true, from: row.date, to: row.date }} value={row.pik} formula="PIK income lines for the day." /></td>
                  <td className="num"><Fig name={`Accretion, ${row.date}`} work={{ kind: 'lines', label: `Accretion, ${row.date}`, causes: ['AMORTIZATION'], pnl: true, from: row.date, to: row.date }} value={row.accretion} formula="Accretion lines for the day." /></td>
                  <td className="num"><Fig name={`Period to date, ${row.date}`} work={{ kind: 'lines', label: `Accrual to ${row.date}`, causes: ['INTEREST_INCOME', 'PIK_INCOME', 'AMORTIZATION'], pnl: true, to: row.date }} value={row.periodToDate} formula="Coupon, PIK and accretion from the first day of the period to this one." /></td>
                  <td className="num"><Fig name={`Receivable, ${row.date}`} value={row.receivable} formula="The interest receivable after the day's lines." rows={[mRow('Receivable the day before', dayMove(row.date) == null ? null : row.receivable - (dayMove(row.date) as number)), wRow(workings, { kind: 'lines', label: `Interest receivable lines, ${row.date}`, balance: 'interestReceivable', from: row.date, to: row.date }, "The day's lines", dayMove(row.date)), mRow('= Receivable after the day', row.receivable)]} /></td>
                  <td><Text name={`Journal, ${row.date}`} value={row.status} formula="Whether the day's lines are posted (the day is locked) or computed." work={{ kind: 'lines', label: `Lines, ${row.date}`, from: row.date, to: row.date, byEntry: true }} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th colSpan={4}>{data.dailyTotals.days} days</th><th className="num"><Fig name={`Coupon, ${data.dailyTotals.days} days`} work={{ kind: 'accrual', part: 'cash' }} value={data.dailyTotals.coupon} formula="Interest income over the days shown." /></th><th className="num"><Fig name={`PIK, ${data.dailyTotals.days} days`} work={{ kind: 'accrual', part: 'pik' }} value={data.dailyTotals.pik} formula="PIK income over the days shown." /></th><th className="num"><Fig name={`Accretion, ${data.dailyTotals.days} days`} work={{ kind: 'lines', label: 'Accretion', causes: ['AMORTIZATION'], pnl: true, from: data.period.from, to: data.period.to }} value={data.dailyTotals.accretion} formula="Accretion over the days shown." /></th><th className="num"><Fig name={`Accrual, ${data.dailyTotals.days} days`} value={money(data.dailyTotals.coupon + data.dailyTotals.pik + data.dailyTotals.accretion)} formula="Coupon, PIK and accretion over the days shown." rows={sumRows([['Coupon', data.dailyTotals.coupon], ['PIK', data.dailyTotals.pik], ['Accretion', data.dailyTotals.accretion]])} /></th><th className="num"><Fig name={`Receivable, ${data.period.to}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'closing' }} value={data.dailyTotals.receivable} formula="The interest receivable after the last day shown." /></th><th></th></tr></tfoot>
          </table>
        </div>
      </Section>
      <PrincipalAndDiscount view={view} terms={data.terms} onChanged={onChanged} />
    </div>
  );
}

const money = (value: number) => Math.round(value * 100) / 100;

/** What each accruing component is, for its working. */
const COMPONENT_WORK: Record<string, ScopedKey | undefined> = {
  'Cash coupon': { kind: 'balance', balance: 'interestReceivable', at: 'accrued' },
  PIK: { kind: 'balance', balance: 'pikReceivable', at: 'accrued' },
  'Discount accretion': { kind: 'pnl', group: 'amortization' },
  Fees: { kind: 'balance', balance: 'feeReceivable', at: 'accrued' },
};

/** Each contract as a bar from its start to the day the engine runs it to, with the end day marked. */
function TermsTimeline({ data }: { data: Data<'accruals'> }) {
  const dated = data.contracts.filter((span) => span.from);
  if (!dated.length) return <p className="resp-note">No interest contracts on this facility: each holder accrues on the security's terms or its own coupon.</p>;
  // Years of quarterly rolls would make a tall chart: draw a window around the one in force; the list below has every one.
  const drawn = contractWindow(dated);
  const spans = drawn.shown;
  const start = spans.map((span) => span.from!).sort()[0];
  const lastEnd = spans.map((span) => span.runsTo || data.period.to).sort().pop()!;
  const end = lastEnd > data.period.to ? (Date.parse(lastEnd) - Date.parse(data.period.to) > 400 * 86400000 ? addDaysText(data.period.to, 120) : lastEnd) : addDaysText(data.period.to, 30);
  const rowHeight = 26;
  const height = spans.length * rowHeight + 34;
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
  return (
    <>
    {drawn.earlier + drawn.later > 0 && <p className="acct-muted">Drawn: the {spans.length} contracts around the one in force. {drawn.earlier ? `${drawn.earlier} earlier` : ''}{drawn.earlier && drawn.later ? ' and ' : ''}{drawn.later ? `${drawn.later} later` : ''} are in the list below.</p>}
    <ChartFrame label="Interest contracts over time" height={height}>
      {({ width }) => {
        const left = Math.min(220, Math.max(140, Math.round(width * 0.2)));
        const x = (date: string) => left + ((Math.min(day(end), Math.max(day(start), day(date))) - day(start)) / Math.max(1, day(end) - day(start))) * (width - left - 12);
        const ticks: string[] = [];
        for (let month = 0; month < 120; month += 3) {
          const date = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
          date.setUTCMonth(date.getUTCMonth() + month);
          const text = date.toISOString().slice(0, 10);
          if (text > end) break;
          if (text >= start) ticks.push(text);
        }
        return (
          <>
            {ticks.map((tick) => <g key={tick}><line className="acct-chart-grid" x1={x(tick)} x2={x(tick)} y1={0} y2={height - 18} /><text className="acct-chart-label" x={x(tick)} y={height - 4} textAnchor="middle">{tick.slice(0, 7)}</text></g>)}
            {spans.map((span, index) => {
              const y = index * rowHeight + 4;
              const a = x(span.from!);
              const engineEnd = span.runsTo || end;
              const b = x(engineEnd);
              const nameText = span.name.length * 6.6 > left - 12 ? `${span.name.slice(0, Math.floor((left - 12) / 6.6) - 1)}…` : span.name;
              return (
                <g key={span.id}>
                  <title>{`${span.name}: ${span.rate}, ${span.from} to ${span.runsTo || 'maturity'}${span.openEnded ? ' (no end date on file)' : ''}`}</title>
                  <text className="acct-chart-label" x={left - 8} y={y + 15} textAnchor="end">{nameText}</text>
                  <rect className={`acct-life-contract${span.pikPct || /PIK/.test(span.election || '') ? ' is-pik' : ''}${span.status === 'In force' ? ' is-on' : ''}`} x={a} y={y + 2} width={Math.max(3, b - a)} height={rowHeight - 10} rx={2} />
                  {span.openEnded && <rect className="acct-life-open" x={b} y={y + 2} width={Math.max(0, x(end) - b)} height={rowHeight - 10} rx={2} />}
                </g>
              );
            })}
            <line className="acct-life-today" x1={x(data.period.to)} x2={x(data.period.to)} y1={0} y2={height - 18} />
          </>
        );
      }}
    </ChartFrame>
    </>
  );
}

function addDaysText(date: string, count: number) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + count);
  return day.toISOString().slice(0, 10);
}

const FIELD_GROUPS: Array<{ title: string; fields: Array<[string, string]> }> = [
  { title: 'Rate', fields: [['CONTRACT_RATE_TYPE', 'Rate type'], ['CONTRACT_FIXED_RATE', 'Fixed rate (%)'], ['CONTRACT_BASE_RATE', 'Base rate'], ['CONTRACT_BASE_RATE_FIXING', 'Fixing (%)'], ['CONTRACT_SPREAD_BPS', 'Spread (bps)'], ['CONTRACT_FLOOR_RATE', 'Floor (%)']] },
  { title: 'PIK', fields: [['CONTRACT_PIK_ELECTION', 'PIK election'], ['CONTRACT_PIK_RATE', 'PIK rate (%)']] },
  { title: 'Payment schedule', fields: [['CONTRACT_PAYMENT_FREQUENCY', 'Frequency'], ['CONTRACT_PAYMENT_DATE', 'Pays on'], ['CONTRACT_INTEREST_PAYMENT_DAY', 'Interest day'], ['CONTRACT_ROLL_DAY', 'Roll day'], ['CONTRACT_RESET_FREQUENCY', 'Resets'], ['CONTRACT_PRINCIPAL_FREQUENCY', 'Principal every']] },
  { title: 'Convention and fees', fields: [['CONTRACT_DAY_COUNT', 'Day count'], ['CONTRACT_CURRENCY', 'Currency'], ['CONTRACT_UNFUNDED_RATE', 'Unfunded rate (%)'], ['CONTRACT_EXIT_FEE_RATE', 'Exit fee (%)'], ['CONTRACT_EFFECTIVE_DATE', 'Effective'], ['CONTRACT_END_DATE', 'Ends']] },
];
const NEEDED = new Set(['CONTRACT_PAYMENT_FREQUENCY', 'CONTRACT_CURRENCY', 'CONTRACT_DAY_COUNT']);

/** The contracts as cards; the chosen one's terms in groups, each value opening its sources; add or change one. */
function Contracts({ view, data, onChanged, onRoll }: { view: AccountingFacilityView; data: Data<'accruals'>; onChanged: () => Promise<void>; onRoll?: (contractId: string) => void }) {
  // The one in force first, then those to come, then the latest ended; the list scrolls past what fits.
  const spans = contractsForList(data.contracts);
  const rows = data.terms.contracts;
  const [chosen, setChosen] = useState<string | null>(spans.find((span) => span.status === 'In force')?.id || spans[spans.length - 1]?.id || null);
  const [editing, setEditing] = useState<ContractRow | 'new' | null>(null);
  const [message, setMessage] = useState('');
  const contract = rows.find((row) => row.id === chosen) || null;
  const span = spans.find((item) => item.id === chosen) || null;
  const display = (code: string, raw: string) => (LIST_OPTIONS[code] || []).find(([value]) => value === raw)?.[1].split(':')[0] || raw;
  return (
    <>
      <div className="acct-contracts">
        <div className="acct-contract-cards">
          <div className="acct-contract-list" role="listbox" aria-label={`Interest contracts, ${spans.length}`} tabIndex={0}>
          {spans.map((item) => (
            <button key={item.id} type="button" role="option" aria-selected={item.id === chosen} className={`acct-contract-card${item.id === chosen ? ' is-chosen' : ''}`} onClick={() => setChosen(item.id)}>
              <span className="acct-contract-name">{item.name}<span className="acct-contract-badges"><span className={`acct-badge is-${item.openEnded ? 'warn' : item.status === 'In force' ? 'ok' : 'muted'}`}>{item.openEnded && item.status !== 'In force' ? 'No end date' : item.status}</span>{item.nameSays != null && <span className="acct-badge is-warn" title={`The name says ${item.nameSays}%; the terms are ${item.rate}. Rename it under Change terms.`}>Name says {item.nameSays}%</span>}</span></span>
              <small>{item.from || '—'} to {item.endOnFile || (item.openEnded ? `${item.runsTo} (next contract)` : 'maturity')} · {item.rate}{item.election ? ` · ${item.election}` : ''}</small>
            </button>
          ))}
          </div>
          {spans.length > 4 && <small className="acct-muted">{spans.length} contracts · scroll for the rest</small>}
          {view.canManage && !editing && <button type="button" className="btn btn-sm" onClick={() => { setMessage(''); setEditing('new'); }}>Add a contract</button>}
        </div>
        {contract && span && !editing && (
          <div className="acct-contract-detail">
            <div className="acct-contract-head">
              <div><strong>{span.name}</strong><small className="acct-sub">Effective {span.from || '—'} · {span.endOnFile ? `ends ${span.endOnFile}` : 'no end date'}{span.openEnded ? ` · the engine ends it ${span.runsTo}` : ''}</small></div>
              {view.canManage && (
                <div className="acct-actions">
                  {onRoll && String((contract as Record<string, unknown>).CONTRACT_BASE_RATE ?? '') !== '' && <button type="button" className="btn btn-sm" title="Roll this contract into its next period: a new version from its end, with a new fixing" onClick={() => onRoll(contract.id)}>Roll</button>}
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => { setMessage(''); setEditing(contract); }}>Change terms</button>
                </div>
              )}
            </div>
            <div className="acct-field-groups">
              {FIELD_GROUPS.map((group) => (
                <div key={group.title} className="acct-field-group">
                  <span className="acct-field-title">{group.title}</span>
                  {group.fields.map(([code, label]) => {
                    const raw = String((contract as Record<string, unknown>)[code] ?? '');
                    const missing = !raw && NEEDED.has(code) && !(code === 'CONTRACT_CURRENCY' && false);
                    return (
                      <Line key={code} label={label} tone={missing ? 'warn' : undefined}>
                        <Bound bind={attrBind(contract.id, 'INTEREST_CONTRACT', code, label, contract.name)} value={raw}>{raw ? display(code, raw) : missing ? 'Not set' : '—'}</Bound>
                      </Line>
                    );
                  })}
                </div>
              ))}
            </div>
            {data.terms.coupons && <CouponSchedule view={view} coupons={data.terms.coupons} />}
            {data.terms.split && <Col title="Split under the agreement among lenders"><UnitrancheSplit view={view} split={data.terms.split} /></Col>}
          </div>
        )}
        {editing && (
          <div className="acct-contract-detail">
            <ContractForm view={view} contract={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onSaved={async (text) => { setEditing(null); setMessage(text); await onChanged(); }} />
          </div>
        )}
      </div>
      {message && <p className="resp-note" role="status">{message}</p>}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Positions

const COLUMN_LABELS: Record<string, string> = {
  par: 'Par', amortizedCost: 'Amortized cost', unrealized: 'Unrealized', fairValue: 'Fair value', interestReceivable: 'Interest rec.', pikReceivable: 'PIK rec.', feeReceivable: 'Fee rec.', gav: 'GAV', pnl: 'P&L',
};
const COLUMN_FORMULAS: Record<string, string> = {
  par: 'Face: lots bought, PIK capitalized, less paydowns and sales.',
  amortizedCost: 'Cost plus discount accreted (premium amortized negative).',
  unrealized: 'Fair value less amortized cost: marks, reversed on what is sold or repaid.',
  fairValue: 'Amortized cost plus unrealized.',
  interestReceivable: 'Interest accrued and not yet received.',
  pikReceivable: 'PIK accrued and not yet capitalized.',
  feeReceivable: 'Fees accrued and not yet received.',
  gav: 'Fair value plus interest, PIK and fee receivable.',
  pnl: 'Income and gains: ties to the P&L tab.',
};

function PositionsTab({ view, data, onTab, onOpen }: FacilityPanelProps & { data: Data<'positions'> }) {
  const name = data.facility;
  const m = data.measures;
  const cols = data.columns as readonly string[];
  const last = data.roll.length - 1;
  const workings = useWorkings();
  const onFileRows = (pick: 'value' | 'par', code: string, attr: string) => data.unfundedOnFile.map((item) => bRow(item.book, formatMoney(item[pick]), item.positionId, 'POSITION', code, attr, item.position, `${attr} on file`));
  const unfundedRows = [...onFileRows('value', 'UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment Amount'), mRow('= Unfunded', data.unfundedOnFile.reduce((acc, item) => acc + (item.value || 0), 0))];
  const cell = (row: (typeof data.roll)[number], col: string) => (row as unknown as Record<string, number | null>)[col] ?? 0;
  const checkRows = (col: string): DerivationRow[] => [
    mRow(data.roll[last - 1].movement, cell(data.roll[last - 1], col)),
    mRow(`Less ${data.roll[0].movement}`, -cell(data.roll[0], col)),
    ...data.roll.slice(1, last - 1).map((row) => mRow(`Less ${row.movement}`, -cell(row, col))),
    mRow('= Check', cell(data.roll[last], col)),
  ];
  const from = data.roll[0].movement.replace('Opening · ', '');
  return (
    <div className="acct-tab">
      <Allocation view={view} data={data} onTab={onTab} onOpen={onOpen} />
      <ParByHolder view={view} data={data} onOpen={onOpen} />
      <Section title={`Our balances · ${from} to ${data.asOf}`} aside={<>{m.price != null ? <>Price <Text name={`Price, ${name}`} value={m.price.toFixed(2)} formula="Fair value over par, times 100." rows={[...ratioRows('Fair value', m.fairValue, 'Par', m.par, wRow(workings, { kind: 'balance', balance: 'fairValue', at: 'closing' }, 'Fair value', m.fairValue), wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, 'Par', m.par)), tRow('= Price (x 100)', m.price.toFixed(2))]} /> · </> : null}{data.holds ? <span className="acct-pos">Every column rolls</span> : <span className="acct-neg">A column does not roll</span>}</>}>
        <div className="acct-tablewrap">
          <table className="acct-table acct-matrix">
            <thead><tr><th>Movement</th>{cols.map((col) => <th key={col} className={`num${col === 'pnl' ? ' acct-pnl-col' : ''}`}>{COLUMN_LABELS[col]}</th>)}</tr></thead>
            <tbody>
              {data.roll.map((row, index) => (
                <tr key={row.movement} className={index === 0 || index === last - 1 ? 'acct-total-row' : index === last ? 'acct-check-row' : undefined}>
                  <td>{row.movement}</td>
                  {cols.map((col) => {
                    const value = (row as unknown as Record<string, number | null>)[col];
                    return <td key={col} className={`num${col === 'pnl' ? ' acct-pnl-col' : ''}`}>{value == null ? <span className="acct-muted">–</span> : <Fig name={`${COLUMN_LABELS[col]}, ${row.movement}`} work={index === last ? undefined : rollWork(row.movement, col)} rows={index === last ? checkRows(col) : undefined} value={value} formula={index === last ? 'Closing less opening less every movement: zero when the column rolls.' : COLUMN_FORMULAS[col]} />}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="acct-muted">Our books added up{data.holders.length > 1 ? ` (${data.holders.length} books)` : ''}. Each row is a movement and each column a balance, so every column rolls on its own; the P&amp;L column ties to the P&amp;L tab. Amortized cost + unrealized = fair value; fair value + receivables = GAV.</p>
      </Section>
      <Section title="Tie-out and items to clear">
        <div className="acct-split-2">
          <Col title="Tie-out to what is on file">
            <table className="acct-table">
              <thead><tr>{data.holders.length > 1 && <th>Book</th>}<th>Measure</th><th className="num">Ours</th><th className="num">On file</th><th className="num">Difference</th><th>Status</th></tr></thead>
              <tbody>
                {data.tieOut.map((row, index) => (
                  <tr key={index}>
                    {data.holders.length > 1 && <td>{row.book}</td>}
                    <td>{row.measure}</td>
                    <td className="num"><Fig name={`${row.measure}, ours, ${row.book}`} work={TIE_WORK[row.measure] ? { ...TIE_WORK[row.measure]!, positionId: row.positionId, bookId: data.holders.find((holder) => holder.positionId === row.positionId)?.bookId } : undefined} value={row.ours} formula={`The holder's ${row.measure.toLowerCase()} in our books at the end day.`} /></td>
                    <td className="num"><OnFile positionId={row.positionId} positionName={row.book} code={row.code} name={row.measure} value={row.onFile} /></td>
                    <td className="num">{row.difference == null ? '—' : <Fig strong name={`${row.measure} difference, ${row.book}`} value={row.difference} formula="Ours less on file." rows={diffRows(`${row.measure}, ours`, row.ours, 'on file', row.onFile, TIE_WORK[row.measure] ? wRow(workings, { ...TIE_WORK[row.measure]!, positionId: row.positionId, bookId: data.holders.find((holder) => holder.positionId === row.positionId)?.bookId }, `${row.measure}, ours`, row.ours) : undefined, row.code ? bRow('Less on file', formatMoney(row.onFile == null ? null : -row.onFile), row.positionId, 'POSITION', row.code, row.measure, row.book) : undefined)} />}</td>
                    <td className={row.status === 'Break' ? 'acct-warn' : row.status === 'Ties' ? 'acct-pos' : 'acct-muted'}>{row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.parBreaks.map((item) => (
              <div key={item.book} className="acct-callout">
                <strong>Likely cause of the par break{data.parBreaks.length > 1 ? `, ${item.book}` : ''}</strong>
                <p>Ours <Fig name={`Par, ${item.book}`} value={item.ours} formula="Face held at the end day." work={{ kind: 'balance', balance: 'par', at: 'closing', bookId: data.holders.find((holder) => holder.book === item.book)?.bookId, positionId: data.holders.find((holder) => holder.book === item.book)?.positionId }} /> against <Fig name={`Par on file, ${item.book}`} value={item.onFile} formula="Funded Par Amount on file." rows={onFileRows('par', 'FUNDED_PAR_AMOUNT', 'Funded Par Amount').filter((row) => row.label === item.book)} />, a difference of <Fig strong name={`Par break, ${item.book}`} value={item.difference} formula="Ours less on file." rows={diffRows('Ours', item.ours, 'on file', item.onFile)} />. {item.likelyCause || 'No face move in the period or on the lots matches it.'} Confirm which side is right.</p>
              </div>
            ))}
          </Col>
          <Col title="How our par got here">
            <table className="acct-table">
              <tbody>
                {data.parHistory.rows.map((row, index) => (
                  <tr key={index}><td className="acct-nowrap">{row.date}</td><td>{row.what}</td><td className="num"><Fig name={`${row.what}, ${row.date}`} value={row.face} rows={[mRow(`Face, ${row.what}`, row.face, row.date)]} formula="Face this lot or face move added (a paydown or sale takes face off)." work={{ kind: 'lines', label: `${row.what}, ${row.date}`, from: row.date, to: row.date, balance: 'cost', byEntry: true, positionId: row.positionId || undefined }} /></td></tr>
                ))}
                {Math.abs(data.parHistory.unexplained) >= 0.01 && <tr><td>Before the period</td><td>PIK, paydowns and sales before the days shown</td><td className="num"><Fig name={`Before the period, ${name}`} value={data.parHistory.unexplained} formula="Par at the end day less the lots as bought and the face moves listed: choose Since opening to list them." rows={diffRows('Par at the end day', m.par, 'the lots and face moves listed', data.parHistory.explained, wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, 'Par at the end day', m.par))} /></td></tr>}
              </tbody>
              <tfoot><tr><th colSpan={2}>Par at {data.asOf}</th><th className="num"><Fig name={`Par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={m.par} formula="Face our holders hold at the end day." /></th></tr></tfoot>
            </table>
          </Col>
        </div>
        <Col title={`Liabilities and items to clear (${data.openItems.length})`}>
          {data.openItems.length === 0 ? <p className="resp-note">Nothing open. Unfunded commitment <Fig name={`Unfunded, ${name}`} value={data.totalUnfunded} formula="Unfunded commitment on file, every holder." rows={unfundedRows} />.</p> : (
            <table className="acct-table">
              <thead><tr><th>Item</th><th>Book</th><th className="num">Amount</th><th>What it means</th></tr></thead>
              <tbody>
                {data.openItems.map((item, index) => (
                  <tr key={index} className="acct-link" onClick={() => onOpen(data.holders.find((holder) => holder.positionId === item.positionId)?.bookId || '', item.positionId)}>
                    <td>{item.kind}</td><td>{item.book}</td>
                    <td className="num">{item.amount == null ? '—' : item.kind === 'Unfunded commitment' ? <OnFile positionId={item.positionId} positionName={item.position} code="UNFUNDED_COMMITMENT_AMOUNT" name="Unfunded Commitment Amount" value={item.amount} /> : <Fig name={item.kind} value={item.amount} formula={item.note} />}</td>
                    <td>{item.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Col>
      </Section>
    </div>
  );
}

type PositionsData = Data<'positions'>;
type ParRoll = PositionsData['parRoll'];
const HOLDER_FILLS = ['#3c8c62', '#2f6f9f', '#7a5cb0', '#b7791f', '#2c7a7b', '#9b4d6e'];
const OUTSIDE_FILL = '#94a3b8';
const UNDRAWN_FILL = '#e2e8f0';

/** The Positions tab's first band: the whole facility, our share of it, the share held outside, and each of our books. */
function Allocation({ view, data, onTab, onOpen }: { view: AccountingFacilityView; data: PositionsData; onTab: (key: FacilityTabKey) => void; onOpen: (bookId: string, positionId: string) => void }) {
  const a = data.allocation;
  const m = a.measures;
  const name = data.facility;
  const workings = useWorkings();
  const held = { source: a.source, outstanding: m.outstanding, contract: a.contract };
  const globalRow = globalValueRow(view, held);
  const parRow = wRow(workings, { kind: 'balance', balance: 'par', at: 'closing' }, 'Our par', m.ourPar);
  const commitmentRow = bRow('Global commitment', formatMoney(m.commitment), view.security.id, 'SECURITY', 'GLOBAL_COMMITMENT_AMOUNT', COMMITMENT_NAME, view.security.name, 'On file for the facility');
  const commitBind = attrBind(view.security.id, 'SECURITY', 'GLOBAL_COMMITMENT_AMOUNT', COMMITMENT_NAME, view.security.name);
  const ourCommitmentRows = sumRows([parRow, ...a.holders.filter((row) => row.unfunded).map((row) => bRow(`Unfunded, ${row.book}`, formatMoney(row.unfunded), row.positionId, 'POSITION', 'UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment Amount', row.position))], m.ourCommitment, '= Our commitment');
  // The strip: each of our books, then the other lenders, then what is undrawn, along the commitment (else the outstanding, else ours alone).
  const whole = m.commitment ?? m.outstanding ?? m.ourPar;
  const segments = [
    ...a.holders.map((row, index) => ({ key: `${row.bookId}:${row.positionId}`, label: row.book, value: row.par, fill: HOLDER_FILLS[index % HOLDER_FILLS.length], open: () => onOpen(row.bookId, row.positionId) })),
    ...(a.outside && a.outside.par > 0 ? [{ key: 'outside', label: a.outside.label, value: a.outside.par, fill: OUTSIDE_FILL, open: undefined }] : []),
    ...(m.undrawn != null && m.undrawn > 0 ? [{ key: 'undrawn', label: 'Undrawn', value: m.undrawn, fill: UNDRAWN_FILL, open: undefined }] : []),
  ];
  const fallback = a.source === 'CONTRACT'
    ? <>No global outstanding is on file, so the Amount on <strong>{a.contract}</strong> stands in: the size when that contract started, which does not move with paydowns or PIK. Set Current Outstanding Amount on the facility from the agent&apos;s notices.</>
    : a.source === 'NONE'
      ? <>No global facility is on file, so the share held outside cannot be shown: only our books are drawn. Set Current Outstanding Amount (and Global Commitment Amount) on the facility from the agent&apos;s register.</>
      : null;
  return (
    <Section title={`Global to held · at ${data.asOf}`} aside={<>{a.role ? <>We are <Bound bind={attrBind(view.security.id, 'SECURITY', 'FACILITY_ROLE', 'Facility Role', view.security.name)} value={a.role}>{a.role.toLowerCase()}</Bound> · </> : null}<More to="global" label="Global tab" onTab={onTab} /></>}>
      {fallback ? <div className="acct-callout"><strong>{a.source === 'CONTRACT' ? 'Global taken from the contract' : 'No global facility on file'}</strong><p>{fallback}</p></div> : null}
      <div className="acct-tiles">
        <Tile label="Global commitment" sub={m.undrawn != null ? <>Undrawn <Fig name={`Undrawn, ${name}`} value={m.undrawn} formula="The global commitment less the funded outstanding." rows={diffRows('Global commitment', m.commitment, 'funded outstanding', m.outstanding, commitmentRow, globalRow)} /></> : 'Funded plus undrawn'}>
          {m.commitment != null ? <Bound bind={commitBind} value={String(m.commitment)}>{formatMoney(m.commitment)}</Bound> : <Text name={`Global commitment, ${name}`} value="Not on file" formula="No Global Commitment Amount on the facility." rows={[tRow(COMMITMENT_NAME, 'Not set')]} />}
        </Tile>
        <Tile label={a.source === 'CONTRACT' ? 'Global · contract Amount' : 'Global outstanding'} sub={a.source === 'CONTRACT' ? <span className="acct-warn">No outstanding on file</span> : a.valuesFrom.outstanding ? `On file from ${a.valuesFrom.outstanding}` : 'Funded, every lender'}>
          <GlobalValue view={view} g={held} name={name} />
        </Tile>
        <Tile label="Ours" sub={<>{m.ourSharePct != null ? <><Pct name={`Our share of global, ${name}`} value={m.ourSharePct} formula="Our par over the global outstanding." rows={ratioRows('Our par', m.ourPar, 'Global outstanding', m.outstanding, parRow, globalRow)} /> of global · </> : null}committed <Fig name={`Our commitment, ${name}`} value={m.ourCommitment} formula="Our par plus each holder's unfunded commitment on file." rows={ourCommitmentRows} /></>}>
          <Fig name={`Our par, ${name}`} work={{ kind: 'balance', balance: 'par', at: 'closing' }} value={m.ourPar} formula="Face our holders hold at the end day." />
        </Tile>
        <Tile label={a.weAreAgent ? 'Other lenders (we are agent)' : 'Held outside'} sub={m.outside != null ? <><Pct name={`Share held outside, ${name}`} value={m.outsideSharePct} formula="Held outside over the global outstanding." rows={ratioRows('Held outside', m.outside, 'Global outstanding', m.outstanding, undefined, globalRow)} /> of global, other lenders</> : 'Needs the global outstanding'}>
          {m.outside != null ? <Fig name={`Held outside, ${name}`} value={m.outside} formula="The global outstanding less our par: held by other lenders, outside the platform." rows={diffRows('Global outstanding', m.outstanding, 'our par', m.ourPar, globalRow, parRow)} /> : <Text name={`Held outside, ${name}`} value="Not known" formula="The global outstanding less our par; no global outstanding is on file." rows={[tRow(OUTSTANDING_NAME, 'Not set'), parRow]} />}
        </Tile>
      </div>
      {a.source !== 'NONE' && whole > 0 && segments.length ? (
        <ChartFrame label={`Global to held for ${name}`} height={30}>
          {({ width }) => {
            let at = 0;
            return (
              <>
                {segments.map((segment) => {
                  const x = (at / whole) * width;
                  const w = Math.max(2, (segment.value / whole) * width);
                  at += segment.value;
                  const share = `${((segment.value / whole) * 100).toFixed(1)}%`;
                  return (
                    <g key={segment.key} className={segment.open ? 'acct-chart-link' : undefined} onClick={segment.open}>
                      <title>{`${segment.label}: ${formatMoney(segment.value)} (${share} of the ${m.commitment != null ? 'commitment' : m.outstanding != null ? 'outstanding' : 'par we hold'})`}</title>
                      <rect x={x} y={4} width={Math.max(1, w - 1)} height={22} fill={segment.fill} />
                      {w > 56 ? <text className="acct-alloc-pct" x={x + 6} y={19} fill={segment.key === 'undrawn' ? '#334155' : '#ffffff'}>{share}</text> : null}
                    </g>
                  );
                })}
              </>
            );
          }}
        </ChartFrame>
      ) : null}
      <ul className="acct-alloc-legend">
        {a.holders.map((row, index) => (
          <li key={`${row.bookId}:${row.positionId}`}>
            <span className="acct-alloc-swatch" style={{ background: HOLDER_FILLS[index % HOLDER_FILLS.length] }} />
            <button type="button" className="acct-linkbtn" onClick={() => onOpen(row.bookId, row.positionId)}>{row.book}</button>{' '}
            <Fig name={`Par, ${row.book}`} work={{ kind: 'balance', balance: 'par', at: 'closing', bookId: row.bookId, positionId: row.positionId }} value={row.par} formula="Face the holder holds at the end day." />{' · '}
            {a.source !== 'NONE' ? <><Pct name={`Share of global, ${row.book}`} value={row.sharePct} formula="The holder's par over the global outstanding." rows={ratioRows(`Par, ${row.book}`, row.par, 'Global outstanding', m.outstanding, undefined, globalRow)} /> of global</> : 'share of global not known'}{a.holders.length > 1 ? <>{' · '}<Pct name={`Share of ours, ${row.book}`} value={row.shareOfOursPct} formula="The holder's par over our par." rows={ratioRows(`Par, ${row.book}`, row.par, 'Our par', m.ourPar, undefined, parRow)} /> of ours</> : null}
          </li>
        ))}
        {a.outside && a.outside.par > 0 ? <li><span className="acct-alloc-swatch" style={{ background: OUTSIDE_FILL }} />{a.outside.label}</li> : null}
        {m.undrawn != null && m.undrawn > 0 ? <li><span className="acct-alloc-swatch" style={{ background: UNDRAWN_FILL }} />Undrawn</li> : null}
      </ul>
    </Section>
  );
}

/** Par from the global outstanding down to each of our books and the share held outside, each column rolling on its own. */
function ParByHolder({ view, data, onOpen }: { view: AccountingFacilityView; data: PositionsData; onOpen: (bookId: string, positionId: string) => void }) {
  const roll: ParRoll = data.parRoll;
  const name = data.facility;
  const workings = useWorkings();
  const m = data.allocation.measures;
  const held = { source: data.allocation.source, outstanding: m.outstanding, contract: data.allocation.contract };
  const value = (row: ParRoll['rows'][number], key: string) => (row.values as Record<string, number | null | undefined>)[key] ?? null;
  const opening = roll.rows[0];
  const closingRow = roll.rows.find((row) => row.key === 'closing')!;
  const moves = roll.rows.filter((row) => row.kind === 'move');
  const globalAt = (row: ParRoll['rows'][number]) => row.key === 'closing' ? globalValueRow(view, held) : bRow(`Global outstanding, ${row.movement.replace('Opening · ', '')}`, formatMoney(value(row, 'global')), view.security.id, 'SECURITY', 'CURRENT_OUTSTANDING_AMOUNT', OUTSTANDING_NAME, view.security.name, held.source === 'CONTRACT' ? 'The contract Amount stands in' : 'As on file that day');
  const scopeOf = (key: string) => {
    const col = roll.columns.find((item) => item.key === key);
    return col?.positionId ? { bookId: col.bookId, positionId: col.positionId } : {};
  };
  const oursRow = (row: ParRoll['rows'][number], key: string) => wRow(workings, { kind: 'balance', balance: 'par', at: row.key === 'opening' ? 'opening' : 'closing', ...scopeOf(key === 'outside' ? 'ours' : key) }, `Our par, ${row.movement.replace(/^(Opening|Closing) · /, '')}`, value(row, 'ours'));
  const figure = (row: ParRoll['rows'][number], key: string, label: string) => {
    const v = value(row, key);
    const cellName = `${label}, ${row.movement}`;
    if (v == null) return <span className="acct-muted">–</span>;
    if (row.kind === 'share') {
      const at = row.key === 'shareOpening' ? opening : closingRow;
      return <Pct name={cellName} value={v} formula={`${label} over the global outstanding on that day.`} rows={ratioRows(label, value(at, key), 'Global outstanding', value(at, 'global'), undefined, globalAt(at))} />;
    }
    if (row.kind === 'check') {
      return <Fig name={cellName} value={v} formula="Closing less opening less every movement: zero when the column rolls." rows={[mRow(closingRow.movement, value(closingRow, key)), mRow(`Less ${opening.movement}`, value(opening, key) == null ? null : -value(opening, key)!), ...moves.map((move) => mRow(`Less ${move.movement}`, value(move, key) == null ? null : -value(move, key)!)), mRow('= Check', v)]} />;
    }
    if (key === 'global') {
      if (row.kind === 'balance') return <Fig name={cellName} value={v} formula="The facility's funded outstanding across every lender, as on file that day." rows={[globalAt(row)]} />;
      return <Fig name={cellName} value={v} formula="The global outstanding at closing less at opening, as on file: the agent's figure, for every lender." rows={diffRows('Global outstanding at closing', value(closingRow, 'global'), 'at opening', value(opening, 'global'), globalAt(closingRow), globalAt(opening))} />;
    }
    if (key === 'outside') {
      if (row.kind === 'balance') return <Fig name={cellName} value={v} formula="The global outstanding less our par that day: held by other lenders." rows={diffRows('Global outstanding', value(row, 'global'), 'our par', value(row, 'ours'), globalAt(row), oursRow(row, 'ours'))} />;
      const ourChange = (value(closingRow, 'ours') ?? 0) - (value(opening, 'ours') ?? 0);
      return <Fig name={cellName} value={v} formula="The change in the global outstanding less the change in ours: what the other lenders' share moved by." rows={diffRows('Change in the global outstanding', value(row, 'global'), 'the change in our par', ourChange)} />;
    }
    return <Fig name={cellName} value={v} work={rollWork(row.movement, 'par', scopeOf(key))} formula={row.kind === 'balance' ? 'Face held that day.' : 'Face this movement added to the holder (a paydown or sale takes face off).'} />;
  };
  return (
    <Section title={`Par from global to held · ${roll.rows[0].movement.replace('Opening · ', '')} to ${data.asOf}`} aside={roll.holds ? <span className="acct-pos">Every column rolls</span> : <span className="acct-neg">A column does not roll</span>}>
      <div className="acct-tablewrap">
        <table className="acct-table acct-matrix">
          <thead>
            <tr>
              <th>Movement</th>
              {roll.columns.map((col) => (
                <th key={col.key} className="num">{col.positionId ? <button type="button" className="acct-linkbtn" onClick={() => onOpen(col.bookId!, col.positionId!)}>{col.label}</button> : col.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {roll.rows.map((row) => (
              <tr key={row.key} className={row.kind === 'balance' ? 'acct-total-row' : row.kind === 'check' ? 'acct-check-row' : row.kind === 'share' ? 'acct-row-muted' : undefined}>
                <td>{row.movement}</td>
                {roll.columns.map((col) => <td key={col.key} className="num">{figure(row, col.key, col.label)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {roll.source === 'NONE' ? (
        <p className="acct-muted">No global outstanding is on file for {name}, so only our side rolls. The global and held-outside columns appear once Current Outstanding Amount is set on the facility.</p>
      ) : (
        <p className="acct-muted">
          Global is the facility across every lender; ours is our books{roll.columns.length > 3 ? ', each with its own column' : ''}; held outside is global less ours, so the two add up to global at both ends.
          Our rows are our own trades, PIK and paydowns. The global outstanding moves only by what is on file for it, so its change is one line, and the share held outside moves by that change less ours.
          {roll.source === 'CONTRACT' ? ` The global figure is the Amount on ${roll.contract}, which does not move.` : !roll.openingKnown ? ' No global outstanding was on file at opening, so its change is not shown.' : ''}
        </p>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Activity

const EVENT_TYPES = ['Cash', 'Accruals', 'PIK', 'Terms', 'Marks', 'Lots', 'Other'] as const;

function ActivityTab({ view, data, onTab }: FacilityPanelProps & { data: Data<'activity'> }) {
  const name = data.facility;
  const t = data.totals;
  const [only, setOnly] = useState<string | null>(null);
  const events = only ? data.events.filter((row) => row.type === only) : data.events;
  const workings = useWorkings();
  const cashRows = (sign: 1 | -1) => data.cashItems.filter((item) => item.cash * sign > 0).map((item) => {
    const working = item.entryId && workings ? workings.entry(item.entryId) : null;
    return mRow(`${item.date} · ${item.type}`, item.cash, undefined, working ? () => toDerivation(working) : undefined);
  });
  const eventWork = (row: (typeof events)[number], balance?: 'interestReceivable'): ScopedKey | undefined => row.entryId ? { kind: 'entry', entryId: row.entryId } : row.from && row.to ? { kind: 'lines', label: row.event, causes: ['INTEREST_INCOME', 'PIK_INCOME', 'AMORTIZATION'], pnl: !balance, balance, from: row.from, to: row.to } : undefined;
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Cash in" sub="Coupons, fees, paydowns and sales"><Fig name={`Cash in, ${name}`} value={t.cashIn} formula="Cash received in the period, every holder." rows={[...cashRows(1), mRow('= Cash in', t.cashIn)]} /></Tile>
        <Tile label="Cash out" sub="Purchases and draws"><Fig name={`Cash out, ${name}`} value={t.cashOut} formula="Cash paid in the period, every holder." rows={[...cashRows(-1), mRow('= Cash out', t.cashOut)]} /></Tile>
        <Tile label="Interest accrued"><Fig name={`Interest accrued, ${name}`} work={{ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }} value={t.interestAccrued} formula="Interest accrued in the period." /></Tile>
        <Tile label="PIK" sub={<>capitalized <Fig name={`PIK capitalized, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'received', negate: true }} value={t.pikCapitalized} formula="PIK moved into par in the period." /></>}><Fig name={`PIK accrued, ${name}`} work={{ kind: 'balance', balance: 'pikReceivable', at: 'accrued' }} value={t.pikAccrued} formula="PIK accrued in the period." /></Tile>
        <Tile label="Realized"><Fig name={`Realized, ${name}`} work={{ kind: 'pnl', group: 'realized' }} value={t.realized} formula="Gains on lots relieved in the period." /></Tile>
        <Tile label="Unrealized" sub={<>change <Fig name={`Unrealized change, ${name}`} work={{ kind: 'pnl', group: 'unrealized' }} value={t.unrealizedChange} formula="Change in unrealized in the period." /></>}><Fig name={`Unrealized, ${name}`} work={{ kind: 'balance', balance: 'unrealized', at: 'closing' }} value={t.unrealized} formula="Fair value less amortized cost at the end day." /></Tile>
      </div>
      <Section title={`Events · ${data.period.from} to ${data.period.to}`}>
        <div className="acct-chips" role="tablist" aria-label="Event type">
          <button type="button" className={`acct-chip${only == null ? ' is-on' : ''}`} onClick={() => setOnly(null)}>All · {data.events.length}</button>
          {EVENT_TYPES.filter((type) => data.counts[type]).map((type) => <button key={type} type="button" className={`acct-chip${only === type ? ' is-on' : ''}`} onClick={() => setOnly(type)}>{type} · {data.counts[type]}</button>)}
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Date</th><th>Type</th><th>Event</th><th className="num">Cash</th><th className="num">Par / face</th><th className="num">Interest rec.</th><th className="num">P&amp;L</th><th>Status</th></tr></thead>
            <tbody>
              {events.length === 0 && <tr><td colSpan={8} className="resp-note">Nothing of this type in the period.</td></tr>}
              {events.map((row, index) => (
                <tr key={`${row.date}|${index}`} className={row.type === 'Terms' ? 'acct-roll-row' : row.type === 'Accruals' ? 'acct-accrual' : undefined}>
                  <td className="acct-nowrap">{row.date}</td>
                  <td><span className={`acct-badge is-${row.type.toLowerCase()}`}>{row.type}</span></td>
                  <td>{row.event}</td>
                  <td className="num">{row.cash == null || !row.cash ? <span className="acct-muted">–</span> : <Fig name={`Cash, ${row.event}`} value={row.cash} formula="Cash the event moved: in positive." work={eventWork(row)} />}</td>
                  <td className="num">{row.face == null ? <span className="acct-muted">–</span> : <Fig name={`Face, ${row.event}`} value={row.face} formula="Face the event moved." work={eventWork(row)} />}</td>
                  <td className="num">{row.interestReceivable == null || !row.interestReceivable ? <span className="acct-muted">–</span> : <Fig name={`Interest receivable, ${row.event}`} value={row.interestReceivable} formula="What the event did to interest receivable." work={eventWork(row, 'interestReceivable')} />}</td>
                  <td className="num">{row.pnl == null || !row.pnl ? <span className="acct-muted">–</span> : <Fig name={`P&L, ${row.event}`} value={row.pnl} formula="The event's income and gain lines." work={eventWork(row)} />}</td>
                  <td><Text name={`Status, ${row.event}`} value={row.status} formula="Posted once the day is locked; computed until then." work={eventWork(row)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.eventsLeftOut > 0 && <p className="resp-note">{data.eventsLeftOut} earlier events are not shown; narrow the period.</p>}
      </Section>
      <div className="acct-split-2">
        <Section title="Accrual by month" aside={<More to="accruals" label="Daily detail" onTab={onTab} />}>
          <table className="acct-table">
            <thead><tr><th>Month</th><th className="num">Interest</th><th className="num">PIK</th><th className="num">Accretion</th><th className="num">Total</th><th>Journal</th></tr></thead>
            <tbody>
              {data.accrualByMonth.length === 0 && <tr><td colSpan={6} className="resp-note">No accrual in the period.</td></tr>}
              {data.accrualByMonth.map((row) => (
                <tr key={row.month}>
                  <td className="acct-nowrap">{row.month}<small className="acct-sub">{row.from.slice(5)} to {row.to.slice(5)}</small></td>
                  <td className="num"><Fig name={`Interest, ${row.month}`} work={{ kind: 'lines', label: `Interest income, ${row.month}`, causes: ['INTEREST_INCOME'], pnl: true, from: row.from, to: row.to }} value={row.interest} formula="The month's daily interest accruals added up." /></td>
                  <td className="num"><Fig name={`PIK, ${row.month}`} work={{ kind: 'lines', label: `PIK income, ${row.month}`, causes: ['PIK_INCOME'], pnl: true, from: row.from, to: row.to }} value={row.pik} formula="The month's PIK accruals." /></td>
                  <td className="num"><Fig name={`Accretion, ${row.month}`} work={{ kind: 'lines', label: `Accretion, ${row.month}`, causes: ['AMORTIZATION'], pnl: true, from: row.from, to: row.to }} value={row.amortization} formula="The month's accretion." /></td>
                  <td className="num"><Fig strong name={`Total, ${row.month}`} work={{ kind: 'lines', label: `Accrual, ${row.month}`, causes: ['INTEREST_INCOME', 'PIK_INCOME', 'AMORTIZATION'], pnl: true, from: row.from, to: row.to }} value={money(row.interest + row.pik + row.amortization)} formula="Interest, PIK and accretion for the month." /></td>
                  <td>{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
        <Section title="Lots" aside={<More to="ledger" label="Tax lots" onTab={onTab} />}>
          <Line label="Open lots"><Text name={`Open lots, ${name}`} value={`${data.lots.open} of ${data.lots.total}`} formula="Lots with face left, of every lot the holders opened." rows={data.openLotList.map((lot) => mRow(`Lot traded ${lot.tradeDate}`, lot.face, 'Face left'))} /></Line>
          <Line label="Relieved in the period"><Text name={`Relieved, ${name}`} value={data.lots.relievedInPeriod || 'None'} formula="Lot reliefs in the period: sales first in, first out; paydowns pro rata, unless a policy says otherwise." rows={data.reliefList.map((relief) => mRow(`${relief.date} · face ${formatMoney(relief.face)}`, relief.cost, 'Cost relieved'))} /></Line>
          <Line label="Next lot turns long-term"><Text name={`Long-term, ${name}`} value={data.lots.nextLongTerm || 'None'} formula="366 days after an open lot's trade date." rows={data.openLotList.map((lot) => tRow(`Lot traded ${lot.tradeDate}`, lot.longTermOn, 'Long-term from'))} /></Line>
          <Line label="Maturity"><Text name={`Maturity, ${name}`} value={data.lots.maturity} formula="The security's Maturity Date, else the latest lot maturity." rows={[bRow('Maturity Date', data.lots.maturity || '—', view.security.id, 'SECURITY', 'MATURITY_DATE', 'Maturity Date', view.security.name, 'On the security')]} /></Line>
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// P&L

function PnlTab({ data }: FacilityPanelProps & { data: Data<'pnl'> }) {
  const name = data.facility;
  const causes = [...new Set(data.daily.flatMap((day) => Object.keys(day.byCause)))];
  const cvm = data.carryVsMark;
  const workings = useWorkings();
  const days = Math.round((Date.parse(`${data.period.to}T00:00:00Z`) - Date.parse(`${data.period.from}T00:00:00Z`)) / 864e5) + 1;
  const openingGav = workings ? workings.valueOf({ kind: 'balance', balance: 'gav', at: 'opening' }) : null;
  const monthEnd = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Total P&L" sub={<><Pct name={`Return, ${name}`} value={data.returnPct} formula="P&L over opening GAV." rows={ratioRows('P&L', data.total, 'Opening GAV', openingGav, wRow(workings, { kind: 'pnl', group: 'total' }, 'P&L', data.total), wRow(workings, { kind: 'balance', balance: 'gav', at: 'opening' }, 'Opening GAV', openingGav))} /> on opening GAV · <Pct name={`Annualized, ${name}`} value={data.annualizedPct} formula="Period return over its days, times 365." rows={[pRow('Period return', data.returnPct), tRow('Days in the period', days), pRow('= Period return × 365 ÷ days', data.annualizedPct)]} /> a year</>}>
          <span className={signed(data.total)}><Fig name={`Total P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={data.total} formula="Income and gains for the period, every holder." /></span>
        </Tile>
        {data.byCause.map((item) => (
          <Tile key={item.key} label={item.label}><span className={signed(item.amount)}><Fig name={`${item.label}, ${name}`} work={{ kind: 'pnl', group: item.key }} value={item.amount} formula={`${item.label} for the period, every holder.`} /></span></Tile>
        ))}
      </div>
      <Section title={`Composition · ${data.period.from} to ${data.period.to}`}>
        <Bars label={`P&L by cause for ${name}`} rows={data.byCause.map((item) => ({ key: item.key, label: item.label, from: 0, to: item.amount, tone: item.amount >= 0 ? 'up' as const : 'down' as const, value: item.amount }))} />
      </Section>
      <Section title="Daily P&L" aside={data.dailyLeftOut ? <span>{data.dailyLeftOut} earlier days not shown</span> : undefined}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Day</th>{causes.map((cause) => <th key={cause} className="num">{cause}</th>)}<th className="num">Own P&amp;L</th><th className="num">Prior-day adj.</th><th className="num">Reported</th><th className="num">Cumulative</th></tr></thead>
            <tbody>
              {data.daily.length === 0 && <tr><td colSpan={causes.length + 5} className="resp-note">No P&amp;L in this period.</td></tr>}
              {data.daily.map((day) => (
                <tr key={day.date}>
                  <td className="acct-nowrap">{day.date}</td>
                  {causes.map((cause) => <td key={cause} className="num"><Fig name={`${cause}, ${day.date}`} work={{ kind: 'lines', label: `${cause}, ${day.date}`, pnlLabel: cause, from: day.date, to: day.date, byEntry: true }} value={day.byCause[cause] ?? 0} formula={`Income and gain lines with cause ${cause} for ${day.date}.`} /></td>)}
                  <td className="num"><Fig name={`Own P&L, ${day.date}`} work={{ kind: 'lines', label: `P&L, ${day.date}`, pnl: true, from: day.date, to: day.date, byEntry: true }} value={day.ownPnl} formula="What the day earned, before adjustments to locked days." /></td>
                  <td className="num">{day.priorDay ? <Fig name={`Prior-day adjustments, ${day.date}`} value={day.priorDay} formula="P&L for this day booked after it was locked." rows={day.priorDayAdjustments.map((item) => mRow(`Booked ${item.bookedOn}`, item.amount))} /> : <span className="acct-muted">–</span>}</td>
                  <td className="num"><Fig strong name={`Reported, ${day.date}`} work={{ kind: 'lines', label: `P&L, ${day.date}`, pnl: true, from: day.date, to: day.date, byEntry: true }} value={day.reported} formula="Own P&L plus the adjustments for this day." /></td>
                  <td className="num"><Fig name={`Cumulative, ${day.date}`} work={{ kind: 'lines', label: `P&L to ${day.date}`, pnl: true, to: day.date }} value={day.cumulative} formula="Reported P&L from the first day of the period to this one." /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th colSpan={causes.length + 1}>Period</th><th className="num"><Fig name={`Own P&L, ${name}`} value={data.dailyTotals.own} formula="Each day's own P&L, added up." rows={diffRows('Reported', data.dailyTotals.reported, 'prior-day adjustments', data.dailyTotals.priorDay)} /></th><th className="num"><Fig name={`Prior-day adjustments, ${name}`} value={data.dailyTotals.priorDay} formula="Adjustments to earlier days booked in the period." rows={[...data.daily.filter((day) => day.priorDay).map((day) => mRow(day.date, day.priorDay)), mRow('= Prior-day adjustments', data.dailyTotals.priorDay, data.dailyTotals.priorDay ? undefined : 'No P&L booked after its day was locked')]} /></th><th className="num"><Fig name={`Reported P&L, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={data.dailyTotals.reported} formula="Every day's reported P&L in the period." /></th><th></th></tr></tfoot>
          </table>
        </div>
      </Section>
      <div className="acct-split-2">
        <Section title="By month">
          <table className="acct-table">
            <thead><tr><th>Month</th>{causes.map((cause) => <th key={cause} className="num">{cause}</th>)}<th className="num">Total P&amp;L</th></tr></thead>
            <tbody>
              {data.byMonth.map((row) => (
                <tr key={row.month}><td>{row.month}</td>{causes.map((cause) => <td key={cause} className="num"><Fig name={`${cause}, ${row.month}`} work={{ kind: 'lines', label: `${cause}, ${row.month}`, pnlLabel: cause, from: `${row.month}-01`, to: monthEnd(row.month) }} value={row.byCause[cause] ?? 0} formula={`The month's ${cause} lines.`} /></td>)}<td className="num"><Fig strong name={`P&L, ${row.month}`} work={{ kind: 'lines', label: `P&L, ${row.month}`, pnl: true, from: `${row.month}-01`, to: monthEnd(row.month) }} value={row.total} formula="The month's reported P&L." /></td></tr>
              ))}
            </tbody>
          </table>
        </Section>
        <Section title="Carry against the mark">
          <Line label="Carry · interest, PIK and fees"><Fig name={`Carry, ${name}`} work={{ kind: 'pnl', group: 'carry' }} value={cvm.carry} formula="Interest, PIK and fees for the period." /></Line>
          <Line label="Accretion"><Fig name={`Accretion, ${name}`} work={{ kind: 'pnl', group: 'amortization' }} value={cvm.accretion} formula="Discount accreted for the period." /></Line>
          <Line label="Mark · change in unrealized"><Fig name={`Mark, ${name}`} work={{ kind: 'pnl', group: 'unrealized' }} value={cvm.mark} formula="Change in unrealized for the period." /></Line>
          <Line label="Realized"><Fig name={`Realized, ${name}`} work={{ kind: 'pnl', group: 'realized' }} value={cvm.realized} formula="Gains on lots relieved." /></Line>
          <Line label="Total" tone="strong"><Fig name={`Total, ${name}`} work={{ kind: 'pnl', group: 'total' }} value={cvm.total} formula="Carry, accretion, mark and realized." /></Line>
          <Line label="Unrealized against cost, end day"><Fig name={`Unrealized, ${name}`} work={{ kind: 'balance', balance: 'unrealized', at: 'closing' }} value={cvm.unrealizedSinceCost} formula="Fair value less amortized cost at the end day." /></Line>
          {cvm.daysOfCarryInMark != null && <p className="acct-muted">The mark below cost is about <Text name={`Days of carry in the mark, ${name}`} value={cvm.daysOfCarryInMark} formula="Unrealized loss over one day's accrual at today's rate." rows={[wRow(workings, { kind: 'balance', balance: 'unrealized', at: 'closing' }, 'Unrealized', cvm.unrealizedSinceCost), mRow("One day's accrual", cvm.dailyAccrual), tRow('= Unrealized loss ÷ one day', cvm.daysOfCarryInMark)]} /> days of coupon.</p>}
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Ledger

function LedgerTab({ view, data, ledgerPart, onLedgerPart, account, onAccount, onLock, onChanged, openLot }: FacilityPanelProps & { data: Data<'ledger'>; openLot: (positionId: string, lotId: string) => void }) {
  const entries = data.entries;
  const books = [...new Set(view.holders.map((holder) => holder.bookId))];
  return (
    <div className="acct-tab">
      {entries && entries.computed > 0 && (
        <div className="acct-issues" role="status">
          <strong className="acct-issues-title">{entries.computed} {entries.computed === 1 ? 'entry' : 'entries'} computed, {entries.posted} posted</strong>
          <p>The other tabs already show these figures; the ledger posts them when their days are locked{Math.abs(data.unpostedPnl) >= 0.01 ? <>, and lags by <Fig name="P&L not yet posted" value={data.unpostedPnl} formula="Income and expense on the holders' lines that are computed, not posted." rows={[tRow('Entries computed', entries.computed), tRow('Entries posted', entries.posted), mRow('= P&L on the computed lines', data.unpostedPnl)]} /> of P&amp;L until then</> : null}.</p>
          <div className="acct-actions">{books.map((bookId) => <button key={bookId} type="button" className="btn btn-sm btn-primary" onClick={() => onLock(bookId)}>Review and lock in {view.holders.find((holder) => holder.bookId === bookId)?.bookName}</button>)}</div>
        </div>
      )}
      <Tabs keys={FACILITY_LEDGER_PART_KEYS} labels={Object.fromEntries(FACILITY_LEDGER_PART_KEYS.map((key) => [key, { label: FACILITY_LEDGER_PARTS[key] }])) as Record<FacilityLedgerPart, { label: string }>} tab={ledgerPart} onTab={onLedgerPart} />
      <div hidden={ledgerPart !== 'journal'}><JournalTab tabs={{ journal: { howToRead: FACILITY_TAB_INFO.ledger.howToRead, data: data.journal } }} /></div>
      <div hidden={ledgerPart !== 'trialBalance'}>
        <TrialBalanceTab tabs={{ trialBalance: { howToRead: FACILITY_TAB_INFO.ledger.howToRead, data: data.trialBalance } }} account={account} onAccount={onAccount} />
        <Section title="Ties to the other tabs">
          <table className="acct-table">
            <thead><tr><th>Account</th><th className="num">Closing</th><th>Should equal</th><th className="num">Figure</th><th className="num">Difference</th><th>Status</th></tr></thead>
            <tbody>
              {data.ties.map((row) => (
                <tr key={row.account}><td>{row.account} {row.name}</td><td className="num"><Fig name={`${row.account} closing`} work={{ kind: 'account', account: row.account, at: 'closing' }} value={row.closing} formula="The account's closing balance over the holders' lines, computed and posted." /></td><td>{row.against}</td><td className="num"><Fig name={row.against} value={row.figure} formula="The balance as the other tab shows it." rows={[tRow('Shown as', row.against), mRow('Figure', row.figure)]} /></td><td className="num"><Fig name={`${row.account} difference`} value={row.difference} formula="Account less figure." rows={diffRows(`${row.account} closing`, row.closing, row.against, row.figure)} /></td><td className={row.status === 'Ties' ? 'acct-pos' : 'acct-warn'}>{row.status}</td></tr>
              ))}
            </tbody>
          </table>
        </Section>
      </div>
      <div hidden={ledgerPart !== 'lots'}><TaxLotsTab tabs={{ lots: { howToRead: FACILITY_TAB_INFO.ledger.howToRead, data: data.lots } }} onLot={openLot} /></div>
      <div hidden={ledgerPart !== 'policies'}><Policies view={view} data={data} onChanged={onChanged} /></div>
    </div>
  );
}

/** The methods in force for the facility, and Confirm: set each default for the facility so it reads as chosen. */
function Policies({ view, data, onChanged }: { view: AccountingFacilityView; data: Data<'ledger'>; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const unconfirmed = data.policies.filter((item) => !item.confirmed);
  async function confirm() {
    setBusy(true);
    setMessage('');
    for (const item of unconfirmed) {
      const result = await setAccountingPolicy({ basis: view.basis, key: item.key, value: item.value, securityId: view.security.id, validFrom: null });
      if (result.error) { setBusy(false); return setMessage(result.error); }
    }
    const books = [...new Set(view.holders.filter((holder) => holder.canManage).map((holder) => holder.bookId))];
    await Promise.all(books.map((bookId) => runAccounting(bookId, view.basis)));
    setBusy(false);
    setMessage(`${unconfirmed.length} ${unconfirmed.length === 1 ? 'policy is' : 'policies are'} now set for ${view.security.name} on ${view.basis}.`);
    await onChanged();
  }
  return (
    <Section title={`Relief, amortization and recognition · ${view.basis}`}>
      <table className="acct-table">
        <thead><tr><th>Policy</th><th>In force</th><th>Set for</th><th>What it means</th></tr></thead>
        <tbody>
          {data.policies.map((item) => (
            <tr key={item.key}>
              <td>{item.policy}</td>
              <td><Text name={item.policy} value={item.choice} formula={item.description || item.choice} /></td>
              <td className={item.confirmed ? undefined : 'acct-warn'}>{item.confirmed ? item.setFor : 'Default · not confirmed'}</td>
              <td>{item.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {view.canManage && unconfirmed.length > 0 && (
        <div className="acct-actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void confirm()}>Confirm for this facility</button></div>
      )}
      {message && <p className="resp-note" role="status">{message}</p>}
    </Section>
  );
}
