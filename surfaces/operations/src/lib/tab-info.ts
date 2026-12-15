/**
 * The hub's tabs: their keys, labels, what each is for and how to read it. Server-safe, so the
 * page and read_surface describe the tabs from one place (docs/SURFACE_TABS.md).
 *
 * Two sets. A fund, a bank account or the whole firm shows the hub tabs. A credit facility,
 * chosen in the tree, shows the facility tabs. Due today opens first in both, for whatever is
 * selected in the tree.
 */

export type HubTab = 'funding' | 'calls' | 'cashRec' | 'cash' | 'forecast' | 'calendar' | 'payments' | 'financing' | 'positions' | 'cashRules';
export type FacilityTab = 'borrowingBase' | 'eligibility' | 'concentration' | 'covenants' | 'draws' | 'certificates';
export type DueTab = 'dueToday';
export type TabKey = DueTab | HubTab | FacilityTab;

export const DUE_TAB: DueTab = 'dueToday';
/** In the order of the analyst's day: fund the deals, call the capital, tie the cash, then the rest. */
export const HUB_TABS: HubTab[] = ['funding', 'calls', 'cashRec', 'cash', 'forecast', 'calendar', 'payments', 'financing', 'positions', 'cashRules'];
/** Tab keys an older link may carry, and the tab that took each over. */
export const RENAMED_TABS: Record<string, TabKey> = { investors: 'calls' };
export const FACILITY_TABS: FacilityTab[] = ['borrowingBase', 'eligibility', 'concentration', 'covenants', 'draws', 'certificates'];
/** The tabs the page shows for a selection: Due today, then the hub's or the facility's own. */
export const tabsFor = (onFacility: boolean): TabKey[] => [DUE_TAB, ...(onFacility ? FACILITY_TABS : HUB_TABS)];

const AMOUNTS = 'Amounts are dollars at the As Of date.';

export const TAB_INFO: Record<TabKey, { label: string; purpose: string; howToRead: string }> = {
  dueToday: {
    label: 'Due today',
    purpose: 'What operations must do before today’s cut-offs and what is blocking it, for the fund, account, facility or firm selected in the tree.',
    howToRead: 'Blocking items (tone breach) come first, then items to watch, earliest first. Blocking: a failed or returned payment or one past its value date, a funding due within two business days that is not ready, a deal whose allocation is confirmed with a fund’s share not set up to fund and a close within five business days (or no close date), a capital call not scheduled whose notice date is today or has passed, a facility test in breach, a borrowing base deficiency, a certificate past due. To watch: a confirmed allocation not set up to fund that closes later, a capital call not scheduled whose notice date is in the next five business days, a payment due today, a transfer proposed but not instructed within two business days, a certificate due within seven days, a facility not scored at the As Of date, a stale bank balance. A fund whose cash does not tie to the bank for its period now closing (to watch, opening that fund’s Cash reconciliation). Each item names the tab where it is worked; byTab counts them by that tab.',
  },
  cash: {
    label: 'Cash',
    purpose: 'How much cash the funds in view hold, where, in which currency, and how much is free to use.',
    howToRead: `${AMOUNTS} Ledger is the bank statement balance at the close of the balance date; available is collected, value-dated cash. Restricted accounts (facility collection and reserve accounts, escrow) are not free. free = unrestricted available − the funds' minimum cash buffers (FUND_MIN_CASH_BUFFER). A balance struck before the prior business day is stale. recordedGaps lists funds whose recorded cash (FUND_CASH_BALANCE) differs from their unrestricted bank balances.`,
  },
  positions: {
    label: 'Positions',
    purpose: 'What the funds in view hold: par, market value, commitments still to fund, what is pledged to which facility, what is on non-accrual, and what is traded but not yet booked.',
    howToRead: `${AMOUNTS} Market value is the position's MARKET_VALUE. Unfunded is the commitment still to fund (revolvers, delayed draws). Pledged value is the agent's assigned value of loans pledged to a credit facility. Traded, not booked counts deal fundings whose plan is ISSUED (traded) but not yet FUNDED (booked).`,
  },
  funding: {
    label: 'Fundings',
    purpose: 'Every deal the funds in view are allocated to or have a funding plan for, with each fund’s share under it: what was allocated, how the fund pays (cash, leverage line, capital call), whether that is set up and whether it is ready, plus the delayed draws to fund and how commitments fall month by month.',
    howToRead: `${AMOUNTS} A deal row adds up its funds. An allocation is what the deal page saved for a fund, funded at close (unfunded commitments are drawn later and listed apart). confirmed is the deal at a stage whose allocation is booked into positions; a deal not yet confirmed is pipeline (listed when it closes within 120 days or has no close date). A fund pays its share through the funding plan of the nearest fund up its family that has one for the deal (a sleeve's share is often paid by its parent's plan); with none, the fund that holds the allocation pays. Each line's state: NO_PLAN (confirmed, no plan), MISMATCH (the plan's cash + line + call differs from the allocation by more than 0.5% or a dollar), NOT_READY (a check fails: approved, cash covers, line notice, call notice, payment instructed within two business days), READY, FUNDED, STALE (the close date passed more than 14 days ago and the plan is not funded) or PIPELINE. notCovered = allocated − planned (all of it with no plan). proposal is what Set up funding offers: free cash first (unrestricted available less the buffer, less cash parts of earlier fundings), then what the fund's and its parents' facilities have available less line parts already planned, then a capital call for the rest. Set up funding saves each plan as a draft; Approve sets a draft plan approved. closingIn7Days and closingIn30Days add up confirmed shares not yet funded whose deal closes within that many days (the plan, or the allocation where larger or with no plan); plannedFundingsIn7Days and plannedFundingsIn30Days add up funding plans and delayed draws dated within that many days. commitments.months splits each calendar month's fundings into cash, line, call and delayed draws.`,
  },
  calls: {
    label: 'Capital calls',
    purpose: 'The next capital call of each fund that calls capital in view, consolidated from everything it pays for (deal fundings, the management fee, fund expenses, subscription line paydown and its costs), less cash on hand and calls already scheduled, with its notice date and each investor’s share; and the calls and distributions to date.',
    howToRead: `${AMOUNTS} A fund calls capital when it has investor commitments (commitment records, or Total Commitments where no fund in its family records any). An amount on a fund with no commitments is called by its vehicles that have them, in proportion to their commitments, or else by the nearest fund above it that has them. The call pays for what falls from the As Of date to coversThrough (by default the quarter end of the call date): the capital call part of each funding plan, the management fee and fund expenses the ladder projects for each quarter end, the subscription line (drawn now, draws proposed and line parts of fundings paid from a subscription line, less repayments proposed) and its projected interest and unused fees. Parts can be left out. amount = parts included − cash on hand (free cash less the cash parts of the fund's fundings in the window, when Put free cash toward it is on) − calls already issued, scheduled or projected in the window. The call date is the first funding close it pays for, else the call already scheduled, else the quarter end. noticeDate = call date − the fund's Capital Call Notice (days) in business days; noticeLate when it has passed. Each investor's share is their commitment over all commitments to the fund; uncalled = commitments − funded calls. Schedule the call saves a scheduled capital call on the fund and gives each funding plan it pays the call's notice date; the ladder then counts the call, not those plans' call parts. history lists calls and distributions of the last six months, upcoming ones and any with an amount outstanding.`,
  },
  forecast: {
    label: 'Cash ladder',
    purpose: 'Every source and use of free cash for the funds in view, shown daily (20 business days), weekly (13 weeks) or monthly (12 months) as the user chooses: investor capital, leverage, the portfolio’s projected interest, fees and principal, and operating costs; the running balance against the buffer; and what can still be raised against what must be held for unfunded commitments (net liquidity).',
    howToRead: `${AMOUNTS} Free cash opens at unrestricted available bank cash. The user picks Daily, Weekly or Monthly; all three are published under ladders.daily, ladders.weekly and ladders.monthly, each with its own lowest point and first shortfall over its own horizon. Each column is a bucket: daily is the next 20 business days (a day's bucket runs to the next business day, so a weekend falls in Friday's), weekly the next 13 weeks (the first runs from the As Of date to the end of its week), monthly the next 12 calendar months (the first runs from the As Of date to the month end). sources and uses list every row the tab draws, grouped. Sources: investor capital (capital calls issued or scheduled, call receivables, the call part of a deal funding), leverage (subscription line draws, asset-based facility draws, the line part of a deal funding), portfolio (interest income, unused and commitment fee income, scheduled amortization, maturities and prepayments, each projected position by position by the cashflow engine from its par, coupon and maturity; a fund's own quarterly forecast only for a fund none of whose positions could be projected), and transfers in. Uses: portfolio (deal fundings gross on the close date, delayed draws), leverage (subscription line and facility repayments, a borrowing base cure when a facility is over its base, facility interest on today's drawn balance at the index plus its spread, unused fees on the undrawn part), investors (declared distributions), operating (management fees at each quarter end on the fund's fee rate and basis, fund expenses at its expense ratio of NAV, payments of other kinds), and transfers out. A recorded payment or facility interest move in the same quarter replaces the projected management fee, expense or facility interest. An index with no forward curve is held flat at the level implied by the positions' printed coupons (indexesHeldFlat). closing below buffer is a shortfall. Each bucket also carries capacity: subscriptionLineAvailability and assetBasedFacilityAvailability (undrawn availability, the lesser of commitment and borrowing base less drawn, less draws to the end of the bucket plus repayments; a repayment at a facility's maturity frees none), uncalled (commitments less funded calls, less calls and call parts to the end of the bucket; null when no fund in view records commitments), unfundedCommitments (undrawn delayed draw and revolver commitments, less delayed draws funded), unfundedReserve (each fund's unfunded commitments times its Unfunded Reserve %; a fund with no % set adds nothing and is listed in gaps.fundsWithNoReservePct) and netLiquidity = closing − buffer + both availabilities + uncalled − unfundedReserve. gaps counts what could not be projected: positions with par but no coupon or terms, past maturity or on non-accrual (one repaid in full is not a gap); funds with no fee rate or expense ratio; facilities with no spread. Asset sales and purchases settling are not on the ladder (trades are not linked to funds). coverage.ratio = (cash + facility availability) / unfunded borrower commitments, against the funds' minimum. Suggestions are an equity transfer from an affiliated entity with cash to spare (when the affiliation allows it), else a facility draw, else a capital call; the Calendar tab gives the date each must start by.`,
  },
  calendar: {
    label: 'Calendar',
    purpose: 'The events ahead for the funds in view (deal fundings, delayed draws, capital calls, distributions, facility draws and payments, certificates, transfers and forecast shortfalls) and each step that must happen before them, with the last day to do it.',
    howToRead: 'Each step is counted back from its event in business days (weekdays; holidays are not taken out). A capital call notice goes out the fund’s Capital Call Notice (days) before; a line or facility draw notice its Line Draw Notice (days) before; a vehicle with no term of its own uses its parent fund’s. A payment or transfer is instructed two business days before its value date. A funding plan is approved by the first notice it needs. status: done (recorded on the record: notice date, issued call, noticed draw, linked payment, approved plan), overdue (the last day has passed), due (within five business days), upcoming, or unset (the fund has no notice term, so there is no date: set it on the fund). Events run 12 months from the As Of date; fundings whose close date passed but are not stale stay on the calendar with their open steps overdue. A shortfall event is the first week a fund’s own forecast falls below its buffer, with the step that would cover it.',
  },
  financing: {
    label: 'Financing',
    purpose: 'How much the funds in view can borrow, how much is drawn, and how close each credit facility is to its limits.',
    howToRead: `${AMOUNTS} For an asset-based facility the borrowing base is the compliance engine's: net eligible collateral × the weighted advance rate, plus principal collection cash, less the unfunded commitment reserve (bbSource ENGINE). Otherwise it is the figure the lender reported (REPORTED). availability = min(commitment, borrowing base) − drawn; negative is a deficiency. breaches and watches count the facility's tests at HARD_BREACH and SOFT_BREACH. A facility not scored at the As Of date has unscored true.`,
  },
  payments: {
    label: 'Payments',
    purpose: 'What payments have been sent from the accounts in view, whether they settled, and which failed, came back or are late.',
    howToRead: `${AMOUNTS} Payments are tracked from the bank or treasury system; the hub does not send or approve them. Status is instructed, sent, settled, failed, returned or cancelled. An issue is a failed or returned payment, one past its value date and not settled, one due today, or one not linked to the funding, draw, transfer, facility payment or distribution it pays for.`,
  },
  cashRec: {
    label: 'Cash reconciliation',
    purpose: 'Whether the bank agrees with the books for the period now closing: at the firm, every fund side by side; for a fund or a bank account, the fund’s own reconciliation, where bank transactions are paired with the positional cash flows they settle, proposed pairs are approved and adjustments posted.',
    howToRead: `Amounts are dollars and cents. With the whole firm (or a fund with no bank account) selected, funds lists each fund's reconciliation for its period now closing: matched pairs, proposed pairs to review, open cash flows and bank transactions, the residual left after adjustments, and tied (the books and the bank agree to the cent), untied funds first. aged counts open items dated before agedCutoff (five business days before the As Of date) and agedAmount their size ignoring sign; oldestOpen is the oldest open item; lastBankDate is the newest bank transaction loaded, and staleFeed is true when it is before the prior business day or there is none. With a fund or bank account selected, the tab is that fund's reconciliation: tieOut is positional cash flows plus position book adjustments (positionTied) against bank transactions plus bank adjustments (bankTied), residual = positionTied − bankTied, and clearingAdjustment is the entry that would tie the period. proposedPairs are pairs the match rules propose (rule, confidencePct, variance = bank amount − the cash flows) that no one has approved; approvedPairs are kept. openBankTransactions and openCashFlows have no pair yet. A pair settled by several bank transactions lists the others under alsoSettledBy. explainedDifference is a difference the rule explains (withholding tax, an agent's fee): approving the pair books it as a bank adjustment with that reason. wouldPairInShadow names a rule in Shadow that would pair an open transaction; it proposes nothing until it is turned on (Match rules tab). A cash flow amount is signed: money leaving the fund is negative. A bank account selection lists that account's open transactions only. Valuation entries (PIK, accretion, unrealized) are not cash and are left out. The reconciliation is built from the position cash flows, not the ledger; where the client's accounting engine is on and cash waits for the bank, an approved pair also posts to the ledger (Cash awaiting bank to Cash, variance to Bank and cash differences).`,
  },
  cashRules: {
    label: 'Match rules',
    purpose: 'The rules that pair bank transactions with cash flows for the selected fund: the rules waiting for a controller, each with the backtest it was proposed on, the rules in the order they run with what each did this period, rules turned down, a rule tried against past periods, and the client’s cash rule finder.',
    howToRead: 'Rules run top to bottom; for each bank transaction the first rule that fits wins. A rule is Proposed (waiting for a controller who did not propose it; it pairs nothing), Shadow (approved, runs beside the others for at least one close and only says what it would pair), On, Off or Retired. Fund rules are the fund’s own; client rules apply to every fund of the client unless narrowed. A loosening change to a rule in use needs two approvers. Backtest evidence replays the rule over the fund’s last periods, earlier periods as they stood when certified: cleared counts breaks it pairs, handPairsReproduced pairs people made by hand that it makes too, wrongPairs pairs that differ from an approved pair or repeat one people unmatched, stoodDown times it found two equally good candidates and paired neither. meetsBar is no wrong pair, pairs in at least two periods and at least three cleared. thisPeriod counts the rule’s proposed, approved, shadow, stood-down and unmatched pairs in the period now closing. With the whole firm selected, choose a fund to see its rules.',
  },
  borrowingBase: {
    label: 'Borrowing base',
    purpose: 'What the pledged collateral supports: eligible collateral, excess over concentration limits, the weighted advance rate, the borrowing base and how much can still be drawn.',
    howToRead: `${AMOUNTS} From the compliance engine's borrowing base test (rule FAC_BORROWING_BASE). Net eligible collateral = assigned value of eligible loans − excess above each concentration limit. advanceAmount = net eligible × the weighted advance rate (each loan's applicable rate weighted by assigned value), less obligor and industry excess at that rate. netAdvances = drawn − principal collection cash + the unfunded commitment reserve (each loan's unfunded commitment × one less its rate). headroom = advanceAmount − netAdvances; negative is a deficiency to cure within the cure period. borrowingBase = advanceAmount + principal cash − reserve. The lender's reported figure is the latest borrowing base report.`,
  },
  eligibility: {
    label: 'Eligibility',
    purpose: 'Which pledged loans count as eligible collateral and which do not, with each loan’s assigned value, applicable advance rate and the facts the facility tests.',
    howToRead: `${AMOUNTS} eligible is whether the compliance engine counted the loan in eligible collateral at the As Of date. outside lists the loan's facts that sit outside the limits the facility states (EBITDA minimum, leverage maximums, currency, non-accrual); the engine's rule also tests loan type, DIP and the approved countries. aboveSchedule is a loan whose applicable advance rate is above the facility's schedule for its class.`,
  },
  concentration: {
    label: 'Concentration limits',
    purpose: 'Each concentration limit in the facility, the share of eligible collateral against it, and the excess above it that is not advanced against.',
    howToRead: 'Shares are percent of eligible collateral by assigned value. Status is the engine’s: Breach above the limit, Watch above nine tenths of it. excess = share above the limit in dollars; bucket excess is taken out of eligible collateral and obligor and industry excess out of the advance amount. Obligor limits are tiered: the largest, the next two, then every other.',
  },
  covenants: {
    label: 'Covenants',
    purpose: 'The facility’s covenants and pool tests (minimum equity, fund debt to equity, parent liquidity, weighted average spread and life, number of eligible loans) and whether advance rates follow the schedule.',
    howToRead: 'Each test is the compliance engine’s result at the As Of date against the limit the facility states. MIN tests fail below the limit, MAX tests above it. The rate schedule test counts eligible loans advanced above their class’s rate; any is a breach.',
  },
  draws: {
    label: 'Draws and repayments',
    purpose: 'Every draw, repayment, interest and fee payment on the facility, what is proposed next, and what the undrawn commitment costs.',
    howToRead: `${AMOUNTS} Movements are the facility's records, newest first; proposed and noticed ones have not settled. unusedFeeAnnual = undrawn commitment × the unused fee (the lower fee above the use step). minUseShortfall = the minimum use after ramp-up less what is drawn, paid for whether drawn or not.`,
  },
  certificates: {
    label: 'Certificates',
    purpose: 'The borrowing base reports sent to and due to the lender, and whether the reported borrowing base agrees with ours.',
    howToRead: `${AMOUNTS} Each report covers one month end and is due the facility's report days after it. overdue is a report still due after its due date. difference = our borrowing base at the As Of date − the latest reported figure; the dates differ, so a gap is a prompt to check, not a break.`,
  },
};
