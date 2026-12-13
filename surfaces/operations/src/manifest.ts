import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'operations',
  title: 'Operations',
  description: 'Cash, positions, funding and commitments, the cash ladder of every source and use with net liquidity, a calendar of steps with their lead times, investor capital, financing, payments, cash reconciliation and the cash match rules across every fund, with borrowing base oversight for each credit facility.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.2.0',
  domains: [
    'FUND', 'BANK_ACCOUNT', 'BANK_TRANSACTION', 'CREDIT_FACILITY', 'FACILITY_DRAW', 'BB_CERTIFICATE', 'FUND_AFFILIATION', 'FUND_TRANSFER', 'PAYMENT',
    'POSITION', 'SECURITY', 'ISSUER', 'DEAL', 'DEAL_FUNDING_PLAN', 'EXPECTED_DRAW', 'CAPITAL_ACTIVITY', 'CASH_FORECAST',
  ],
  guide: {
    summary: 'The operations hub: pick the whole firm, a fund, a credit facility or a bank account in the tree, then pick a view of it in the tabs. Due today, the first tab, lists what must be done before the cut-offs for what is selected.',
    tasks: [
      { title: 'See what is due today', steps: ['Choose All funds, a fund, a facility or an account in the tree.', 'Open Due today. The count on the tab turns red when anything is blocking; blocking items come first.', 'Choose an item to open the tab where it is worked.'] },
      { title: 'See where the cash is', steps: ['Choose All funds or a fund in the tree.', 'Open Cash. Free cash is unrestricted available cash less the funds’ minimum buffers; a stale balance is marked.'] },
      { title: 'Check a funding is ready', steps: ['Open Funding.', 'Each row shows Ready or how many checks are left; right-click it for the checks: Approved, Cash covers, Line notice, Call notice and Payment instructed.'] },
      { title: 'Read the cash ladder', steps: ['Choose All funds, a fund or a facility in the tree.', 'Open Cash ladder.', 'Choose Daily, Weekly or Monthly above the facts: Daily shows the next 20 business days, Weekly the next 13 weeks, Monthly the next 12 months.', 'Select a bar in the chart to mark its column in the ladder. Right-click a figure for the flows in it.', 'Read down Sources of cash, Uses of cash, then Capacity and reserves. A count under a row, such as positions not projected, lists the records missing a term; right-click it.', 'Open What the projected rows assume for the index level held flat and the other assumptions.'] },
      { title: 'Set a fund’s unfunded reserve', steps: ['Open the fund’s record and set Unfunded Reserve under Liquidity, as a percentage of its unfunded borrower commitments.', 'Open Cash ladder. Unfunded reserve and Net liquidity now count it; until it is set, the fund is listed under Unfunded reserve.'] },
      { title: 'Find a cash shortfall and cover it', steps: ['Open Cash ladder. A red Closing free cash is below the buffer; First shortfall names the first one.', 'Under To cover the shortfalls, choose Propose it, or choose New transfer and fill in Kind, From, To, Amount, Value date and Reason.', 'Choose Propose transfer. It saves only when an affiliation allows it and the sender keeps its buffer.'] },
      { title: 'See what must start, and by when', steps: ['Open Calendar. Each event shows the steps due before it, counted back by the fund’s notice terms.', 'Choose Previous or Next to change month, or choose a day to list its steps.', 'A step marked No notice term needs the fund’s Capital Call Notice (days) or Line Draw Notice (days) set.'] },
      { title: 'Check a facility’s borrowing base', steps: ['Open the fund in the tree and choose the facility under it, or choose it on the Financing tab.', 'Open Borrowing base for eligible collateral, excess, the weighted advance rate, the borrowing base, headroom and what is available to draw. Choose Score again to score its rules at the As Of date.', 'Open Eligibility for the loans the engine counted, Concentration limits for each limit and its excess, Covenants for the covenants and pool tests, Draws and repayments, and Certificates for the reports to the lender.'] },
      { title: 'Chase a payment', steps: ['Open Payments. Rows with an issue come first: failed, returned, past their value date, due today or not linked to what they pay for.'] },
      { title: 'Reconcile a fund’s cash to the bank', steps: ['Choose the fund (or one of its bank accounts) in the tree, or choose All funds, open Cash reconciliation and choose the fund in the list.', 'Under Review tray, choose Approve on each pair the rules propose, or Approve all.', 'Choose a bank transaction under Bank transactions, check the cash flows that settle it under Positional cash flows, then choose Pair (it names how many cash flows are checked). Choose Approve match for a proposed pair, or Unmatch to undo an approved one.', 'Use the All, Open, Proposed and Approved buttons, the Account list and Search to narrow the lists.', 'When something is left, read Tie-out: enter the Amount, choose the Side and give a Reason, then choose Post adjustment.', 'Where the client\'s accounting engine is on and cash waits for the bank (Accounting, Setup, Engine), an approved pair posts to the ledger within a minute: the bank\'s cash moves from Cash awaiting bank to Cash on the bank\'s date, and any variance to Bank and cash differences. Unmatch takes it back out.'] },
      { title: 'Change how cash is matched', steps: ['Choose the fund in the tree and open Match rules.', 'Under Rules in order, use the arrows beside a fund rule to change the order (the first rule that fits wins) and its On box to turn it off. A fund on the standard rules gets its own copy the first time they change.', 'For a client rule, choose Turn off, or give a reason and choose Retire.'] },
      { title: 'Approve a proposed match rule', steps: ['Choose the fund and open Match rules. Under Waiting for a decision, each rule shows what it pairs and its backtest: Cleared, Hand pairs made again, Wrong pairs, Periods and Stood down. Right-click a figure for each period.', 'Choose Approve to shadow (or Approve change). You cannot approve a rule you proposed, and approving needs the accounting approve right; a change that loosens a rule needs two approvers.', 'To turn it down, write why in the note and choose Reject.', 'An approved rule runs in Shadow: on Cash reconciliation, an open bank transaction it would pair says Would pair in shadow. After a close, choose Turn on under Rules in order.'] },
      { title: 'Try a new match rule', steps: ['Open Match rules and go to Try a rule.', 'Fill in what the bank lines share: Counterparty, Description says, Cash flow type, Shape, Pairing key, Business days apart and the tolerances. For a known shortfall such as withholding tax, give the Difference reason and Difference up to (%) instead of a wide tolerance.', 'Choose Backtest. It replays the rule over the fund’s last four periods, earlier ones as certified, and lists any wrong pair.', 'Write what the rule is for and choose Propose rule. It waits under Waiting for a decision for another controller.'] },
      { title: 'Let the rule finder propose rules', steps: ['Open Match rules and go to Rule finder. The first time, choose Set up the rule finder.', 'Optionally say what to look at, then choose Find rules for this fund. The run groups what stays unmatched, tests rules against past periods and proposes only those with no wrong pair.', 'Its proposals appear under Waiting for a decision.'] },
    ],
    terms: [
      { term: 'Tie-out', meaning: 'Positional cash flows plus position book adjustments against bank transactions plus bank adjustments for the period. Tied when they agree to the cent.' },
      { term: 'Proposed pair', meaning: 'A bank transaction and the cash flows a match rule says settle it, waiting for someone to approve it.' },
      { term: 'Shadow', meaning: 'An approved match rule that runs beside the others for at least one close and only says what it would pair, before it is turned on.' },
      { term: 'Backtest', meaning: 'A rule replayed over the fund’s past periods, as certified, and scored against what people approved and unmatched.' },
      { term: 'Explained difference', meaning: 'A difference a rule gives a reason for, such as withholding tax. Approving the pair books it as a bank adjustment with that reason.' },
      { term: 'Free cash', meaning: 'Unrestricted available bank cash less the minimum cash buffer.' },
      { term: 'Restricted', meaning: 'Cash in lender-controlled collection or reserve accounts, or escrow.' },
      { term: 'Assigned value', meaning: 'The facility agent’s value of a pledged loan, the amount the advance rate applies to.' },
      { term: 'Net eligible collateral', meaning: 'Assigned value of eligible loans less the excess above each concentration limit.' },
      { term: 'Weighted advance rate', meaning: 'Each eligible loan’s applicable advance rate weighted by its assigned value.' },
      { term: 'Headroom', meaning: 'What the collateral supports less net advances. Negative is a borrowing base deficiency.' },
      { term: 'Net liquidity', meaning: 'Closing free cash less the minimum buffer, plus subscription line and asset-based facility availability and uncalled capital, less the unfunded reserve.' },
      { term: 'Unfunded reserve', meaning: 'The share (Unfunded Reserve) of a fund’s undrawn delayed draw and revolver commitments it keeps back to fund them.' },
      { term: 'Equity transfer', meaning: 'A contribution, distribution or return of capital between affiliated fund entities, such as a fund and its financing vehicle.' },
    ],
  },
};
