/**
 * The hub's tabs: their keys, labels, what each is for and how to read it. Server-safe, so the
 * page and read_surface describe the tabs from one place (docs/SURFACE_TABS.md).
 *
 * Two sets. A fund, a bank account or the whole firm shows the hub tabs. A credit facility,
 * chosen in the tree, shows the facility tabs.
 */

export type HubTab = 'cash' | 'positions' | 'funding' | 'forecast' | 'investors' | 'financing' | 'payments' | 'cashRec';
export type FacilityTab = 'borrowingBase' | 'eligibility' | 'concentration' | 'covenants' | 'draws' | 'certificates';
export type TabKey = HubTab | FacilityTab;

export const HUB_TABS: HubTab[] = ['cash', 'positions', 'funding', 'forecast', 'investors', 'financing', 'payments', 'cashRec'];
export const FACILITY_TABS: FacilityTab[] = ['borrowingBase', 'eligibility', 'concentration', 'covenants', 'draws', 'certificates'];

const AMOUNTS = 'Amounts are dollars at the As Of date.';

export const TAB_INFO: Record<TabKey, { label: string; purpose: string; howToRead: string }> = {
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
    label: 'Funding',
    purpose: 'What the funds in view must fund, when, from which fund and source, and whether each funding is ready to go.',
    howToRead: `${AMOUNTS} A row is a deal funding (one fund's share of a deal, split into cash, leverage line and capital call) or a fund's share of a projected delayed draw (split by what each fund holds in the tranche). A row is ready when every check passes: the plan is approved, free cash covers the cash part after the fundings dated before it, the line and call parts have notice dates, and a payment is instructed when it is due within two business days. due7/30/90 add up fundings dated within that many days. Withdrawn and cancelled plans are left out. A plan whose close date passed more than 14 days ago and is not funded is stale: it is listed last, flagged to tidy, and left out of the totals, the forecast and Due today.`,
  },
  forecast: {
    label: 'Liquidity forecast',
    purpose: 'Whether the funds in view keep enough free cash over the next 13 weeks and four quarters, where they fall short, and what would cover it.',
    howToRead: `${AMOUNTS} Week 1 opens with unrestricted bank cash. Inflows: call receivables, calls issued or scheduled, proposed facility draws, transfers in, and the funds' quarterly forecast of interest and repayments spread over the quarter's weeks. Outflows: the cash part of deal fundings (not stale ones; see Funding), delayed draws, declared distributions, facility repayments, interest and fees, transfers out and payments not tied to any of those. A week whose closing cash is below the buffer is a shortfall. Quarters after the 13 weeks come from the quarterly forecast. coverage.ratio = (cash + facility availability) / unfunded borrower commitments, against the funds' minimum. Suggestions are an equity transfer from an affiliated entity with cash to spare (when the affiliation allows it), else a facility draw, else a capital call.`,
  },
  investors: {
    label: 'Investor capital',
    purpose: 'What the funds in view have called from and paid to investors, what is still outstanding, and the calls and distributions in progress.',
    howToRead: `${AMOUNTS} Called is funded calls dated on or before the As Of date; distributed is paid distributions. Outstanding is the part of funded calls investors have not paid; past due is outstanding on a call whose date has passed. Upcoming calls are issued, scheduled or projected; declared distributions are declared, scheduled or projected.`,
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
    purpose: 'Whether the bank agrees with the books for every fund in view, and what is still unexplained.',
    howToRead: `${AMOUNTS} Each row is a fund's cash reconciliation for its current close period, read the way fund reconciliation reads it: matched pairs, proposed pairs to review, open cash flows and bank transactions, and the residual left after adjustments. tied is true when the books and the bank agree. Work the items on the fund's Cash reconciliation tab.`,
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
