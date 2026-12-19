import type { SurfaceRoutingCase } from './surface-routing';

/**
 * The questions the surface routing eval asks, each from the home page. Records are named as
 * they are on the hosted project's client with data (BILL_MCMahON). Change them here when the
 * data changes; the runner resolves each name to its id and fails a case whose record is gone.
 */
export const SURFACE_ROUTING_CASES: SurfaceRoutingCase[] = [
  {
    name: 'fund',
    question: 'What stands out on Halyard Senior Credit Fund II right now? Any liquidity or concentration concerns?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Fund surface',
  },
  {
    // The fund page's Compliance tab: Tools > Compliance's Results for the fund and the funds under it.
    // A fund opens on the fund page with its standard tabs; the FUND_HOME handoff is off (shape_facts.sql).
    name: 'fund compliance',
    question: 'Which compliance tests is Cascade Credit Opportunities II or its sleeves closest to breaching, and how much capacity is left on each?',
    recordName: 'Cascade Credit Opportunities II',
    expectSurface: true,
    surfaceName: 'Fund surface',
  },
  {
    // A fund opens on the fund page (the FUND_HOME handoff is off in supabase/seed/shape_facts.sql); strategy mix is on its Exposure tab.
    name: 'fund strategies',
    question: 'How is Halcyon Multi-Strategy Credit Fund I split across its strategies, and how levered are its corporate borrowers?',
    recordName: 'Halcyon Multi-Strategy Credit Fund I',
    expectSurface: true,
    surfaceName: 'Fund surface',
  },
  {
    // The fund page's All positions tab: the saved position view over every fund, with the dashboard family resolved per row.
    name: 'fund all positions',
    question: 'On Halcyon Multi-Strategy Credit Fund I, open the All positions tab: how many positions do our funds hold by product type, and what is the fair value of the real estate positions?',
    recordName: 'Halcyon Multi-Strategy Credit Fund I',
    expectSurface: true,
    surfaceName: 'Fund surface',
  },
  {
    name: 'clo',
    question: 'Anything worrying on Granite Peak CLO 2023-1?',
    recordName: 'Granite Peak CLO 2023-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The CLO surface's Matrix tab: the Moody's matrix point in force and every point scored against the book.
    name: 'clo matrix',
    question: "Which Moody's matrix point is Granite Peak CLO 2023-1 on, does it pass there, and which point gives it the most WARF room?",
    recordName: 'Granite Peak CLO 2023-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The CLO surface's Collateral tab: the Industry, Moody's rating, Maturity and Obligor views.
    name: 'clo collateral',
    question: 'Which industries and obligor groups is Granite Peak CLO 2023-1 most concentrated in, and how much of its par matures in each year?',
    recordName: 'Granite Peak CLO 2023-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The CLO surface's KPIs tab: "Across every CLO" lists the open CLO first (thisClo), then the others.
    name: 'clo kpis across clos',
    question: 'How does Granite Peak CLO 2023-1 compare with our other CLOs on WARF, WAS and the senior OC test?',
    recordName: 'Granite Peak CLO 2023-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The CLO surface's KPIs tab: the comparison also lines CLOs up by composition (industry, Moody's rating, maturity, spread), in compositionAcrossClos.
    name: 'clo composition across clos',
    question: 'How does the industry and rating mix of Cedar Point CLO 2027-1 compare with our other CLOs?',
    recordName: 'Cedar Point CLO 2027-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The CLO surface's Hypo tab: trades live on the page, so read off it the tab says where they are entered.
    name: 'clo hypo',
    question: 'What would Cedar Point CLO 2027-1 look like if we added a what-if trade, and where do I enter one?',
    recordName: 'Cedar Point CLO 2027-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The CLO surface's Overrides tab: values the manager set for this CLO in place of the global ones, read when the page is closed.
    name: 'clo overrides',
    question: 'Has the manager of Cedar Point CLO 2027-1 classified any issuer differently from the global industry, and why?',
    recordName: 'Cedar Point CLO 2027-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The CLO surface's Model tab: a warehousing CLO's targets against its fills, and the Model, Blended and Filled portfolios scored on its tests.
    name: 'clo model',
    question: 'How far has Cedar Point CLO 2027-1 filled its model portfolio, and which indenture tests fail in the blended portfolio?',
    recordName: 'Cedar Point CLO 2027-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    // The investor surface: an investor is covered (listed under alsoOn). Its KYC tab says why the
    // investor stands where it does, and its Alerts tab carries the sanctions match behind a hold.
    // Read only for a caller with kyc.read; the published stories carry no personal details.
    name: 'investor kyc',
    question: 'Is Tamarind Capital Partners cleared for KYC? If not, what is holding it and who is the match on?',
    recordName: 'Tamarind Capital Partners',
    expectSurface: true,
    surfaceName: 'Investor surface',
  },
  {
    // The BDC surface: a fund whose structure is Public BDC opens on it. Coverage is on its Dividends tab.
    name: 'bdc',
    question: 'Is Harbor Senior Income covering its dividend, and how much room does it have under its asset coverage minimum?',
    recordName: 'Harbor Senior Income',
    expectSurface: true,
    surfaceName: 'BDC',
  },
  {
    // The BDC surface's Tax & RIC tab: the RIC and BDC tests, read from their compliance rules' results.
    name: 'bdc ric tests',
    question: 'Is Meridian Credit Fund I passing its RIC diversification and qualifying asset tests, and by how much?',
    recordName: 'Meridian Credit Fund I',
    expectSurface: true,
    surfaceName: 'BDC',
  },
  {
    // The BDC surface's Compliance tab: Tools > Compliance's Results for the BDC and its sleeves.
    name: 'bdc compliance',
    question: 'Which compliance tests is Harbor Senior Income or its sleeves closest to breaching, and how much capacity is left?',
    recordName: 'Harbor Senior Income',
    expectSurface: true,
    surfaceName: 'BDC',
  },
  {
    // The BDC surface's Returns and Liquidity tabs: total return for shareholders and sources against uses.
    name: 'bdc returns liquidity',
    question: 'What total return did Meridian Credit Fund I give shareholders over the last four quarters, and can it cover its unfunded commitments?',
    recordName: 'Meridian Credit Fund I',
    expectSurface: true,
    surfaceName: 'BDC',
  },
  {
    name: 'deal',
    question: 'How is syndication going on Project Halyard? How much is still to place?',
    recordName: 'Project Halyard',
    expectSurface: true,
    // The deal's surface definition (DEAL_PIPELINE), as surface_definitions names it.
    surfaceName: 'Deal record',
  },
  {
    // The Compliance tab on a deal with nothing saved yet: each fund's checks on its book as it stands (nothingSaved).
    name: 'deal compliance nothing saved',
    question: 'Which compliance checks are near or over their limits for the funds on Project Tessera?',
    recordName: 'Project Tessera',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Allocation tab's booking: whether the saved allocation is booked into the funds' positions.
    name: 'deal booked positions',
    question: 'Is the allocation on Project Halyard confirmed, and how much of it is booked into the funds\' positions?',
    recordName: 'Project Halyard',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Allocation tab's certification control: the client's rule, who saved last, and the saved versions.
    name: 'deal allocation certification control',
    question: 'On Project Halyard, does a second person have to certify the allocation before it can be confirmed, who saved it last, and what did the latest saved version change?',
    recordName: 'Project Halyard',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Funding tab: each fund's split, the steps counted back from the close and each fund's free cash around it.
    name: 'deal funding',
    question: 'On Project Halyard, how is each fund paying for its share, when must the capital call and line draw notices go out, and does the deal take any fund below its cash buffer?',
    recordName: 'Project Halyard',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Servicing tab's projected cash flows and rate build, from the cashflow engine.
    name: 'deal servicing',
    question: 'When is the next projected payment on Project Halyard, how much is it, and what rate is the term loan accruing at?',
    recordName: 'Project Halyard',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Servicing tab's actual months: the cash flows on file for our positions against what was due.
    name: 'deal servicing actuals',
    question: 'On Project Linden, did we receive the interest that was due over the last year, and was any payment short or unpaid?',
    recordName: 'Project Linden',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Financials tab: LTM, then reported quarters from the latest back; the borrower's forecast after the last one reported is published even while the grid hides it (Forecast off).
    name: 'deal financials',
    question: 'What does Cormorant Supply forecast for revenue over the next four quarters on Project Cormorant, and how does that compare with the last quarter it reported?',
    recordName: 'Project Cormorant',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Financials tab against our underwritten case: the plan statements with basis Underwritten, set beside the reported quarters and LTM.
    name: 'deal financials underwritten',
    question: 'On Project Brightwater, how did revenue and EBITDA for the last twelve months come in against our underwritten case, and in which quarter did the gap open up?',
    recordName: 'Project Brightwater',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Financials tab's twelve months: four quarters added up, or a reported LTM rolled forward (pro forma) when fewer are on file.
    name: 'deal financials twelve months',
    question: 'Is the LTM EBITDA on Project Northwind four reported quarters or a pro forma figure, and what does it start from?',
    recordName: 'Project Northwind',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Narrative tab: the latest written report on the deal (the IC credit update), its as-of date and schedule.
    name: 'deal narrative',
    question: 'What did the latest credit update on Project Brightwater conclude, when was it written, and is it scheduled to run again?',
    recordName: 'Project Brightwater',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The fund's Narrative tab: the latest fund review (the full rundown), read off the page through the tab added to the fund surface.
    name: 'fund narrative',
    question: 'What did the latest fund review on Cascade CO II: Main Fund say about liquidity and the positions to watch, and when was it written?',
    recordName: 'Cascade CO II: Main Fund',
    expectSurface: true,
    surfaceName: 'Fund surface',
  },
  {
    // A real estate credit deal's Property financials tab: the full operating statement against underwriting.
    name: 'deal property financials',
    question: 'On Harborview Medical Office, how do the medical office building\'s real estate taxes and NOI for the latest twelve months compare with underwriting, and what is DSCR on NOI and on net cash flow?',
    recordName: 'Harborview Medical Office',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    name: 'ocio',
    question: 'Is the Commonwealth Teachers’ Retirement program on track against its mandate targets and deployment pace?',
    recordName: 'Commonwealth Teachers\' Retirement',
    expectSurface: true,
    // No surface rule opens a client program on it: read_surface lists it under alsoOn.
    surfaceName: 'Client Management',
  },
  {
    // The CRM's company view: past cadence against its tier, its last touch, people touched and key seats.
    name: 'crm company coverage',
    question: 'In the CRM, when did we last speak with Ashgrove Partners, is it past cadence for its tier, who there have we not been in touch with in the last 90 days, and which key seats are missing?',
    recordName: 'Ashgrove Partners',
    expectSurface: true,
    surfaceName: 'CRM',
  },
  {
    // The Operations hub's Cash ladder and Calendar for a fund: the lowest point, a shortfall and the steps with their last days.
    name: 'operations cash ladder',
    question: 'In the operations hub, where does Halyard Senior Credit Fund II\'s free cash hit its lowest point over the next year, and which capital call or draw notices must go out in the next two weeks?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    // Expected equity flows: entered dividends, distributions, exits and calls on positions with no schedule.
    name: 'operations expected equity cash',
    question: 'In the operations hub, what cash do we expect from equity and fund-interest positions over the next year, which of it was entered by hand, and which positions have nothing expected?',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    // The Cash ladder's projected sources and uses, and capacity: interest, maturities, facility costs, fees, the unfunded reserve and net liquidity.
    name: 'operations sources and uses',
    question: 'For Halyard Senior Credit Fund II in the operations hub, how much interest and principal do we expect back from the portfolio next quarter, what do facility interest and management fees cost, and what is net liquidity after the unfunded reserve?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    // Cash reconciliation is worked on the Operations hub (not the close): a fund's tie-out, proposed pairs and open items.
    name: 'operations cash reconciliation',
    question: 'In operations, does Halyard Senior Credit Fund II\'s cash tie to the bank this period, and which bank transactions are still unmatched or waiting for a proposed pair to be approved?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    // Fundings by deal: confirmed allocations, each fund's share and whether its funding plan is set up and ready.
    name: 'operations fundings by deal',
    question: 'In operations, which deals with confirmed allocations still need a funding plan for Halyard Senior Credit Fund II, and how would each share be paid between cash, the line and a capital call?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    // Capital calls: the next consolidated call for a fund, what it pays for and each investor's share.
    name: 'operations capital call',
    question: 'In operations, what should Halyard Senior Credit Fund II\'s next capital call be, which fundings, fees and expenses does it cover, when must the notice go out, and what does each investor owe?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    // Match rules sit beside the cash reconciliation on the Operations hub: rules waiting for a controller, with their backtest.
    name: 'operations match rules',
    question: 'In operations, which cash match rules are waiting for approval on Halyard Senior Credit Fund II, how many breaks would each have cleared in past periods, and did any make a wrong pair?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    // A credit facility opens on no surface of its own: read_surface lists the Operations hub under alsoOn.
    name: 'operations facility',
    question: 'How much headroom is left in the borrowing base on the Funding I senior secured revolver, and is any concentration limit breached?',
    recordName: 'Funding I senior secured revolver',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    name: 'ocio pipeline',
    question: 'For Project Lantern in the commitment pipeline, how much of our hold is staged and does it need attention?',
    recordName: 'Project Lantern',
    expectSurface: true,
    // The deal opens on its own deal record; read_surface lists Commitment Pipeline under alsoOn.
    surfaceName: 'Commitment Pipeline',
  },
  {
    // The open deal's sleeves: a withdrawn plan (previousPlan) and whether Stage again can resubmit it.
    name: 'ocio pipeline withdrawn plan',
    question: 'On Project Lantern in the commitment pipeline, has any sleeve withdrawn its funding plan, and can it be staged again?',
    recordName: 'Project Lantern',
    expectSurface: true,
    surfaceName: 'Commitment Pipeline',
  },
  {
    name: 'report',
    question: 'Does the report to investors for Halyard Senior Credit Fund II tie out, and what are its headline figures?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    // A standalone surface: a fund with a report template set up is covered, listed under alsoOn.
    surfaceName: 'Reports',
  },
  {
    // The Design tab: the template's blocks, charts, queries and theme, from the same tab builder.
    name: 'report design',
    question: 'How is the report to investors for Halyard Senior Credit Fund II laid out: which charts and tables does it have, and what font does it use?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reports',
  },
  {
    // A standalone page: a fund with a NAV statement has a reconciliation, listed under alsoOn. The Decision desk tab
    // gives the verdict at materiality, what needs a person first, and reported NAV walked to proposed.
    name: 'fund reconciliation breaks',
    question: 'Can we certify the Q3 NAV close for Halyard Senior Credit Fund II on the reconciliation? What is in the way, and what would NAV be once the material items are booked?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // The Decision desk tab also carries each entry's write-up and suggestion, and breaks a person explained (kind 'explained').
    name: 'fund reconciliation write-ups',
    question: 'On the Halyard Senior Credit Fund II reconciliation, which breaks still need clearing, what does the agent suggest for each, and which have already been explained?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // The Rec inputs tab: each input's gaps (values a person may fill in by hand) and fills (values entered by hand,
    // with who, when and whether the file has since replaced them), and the file each review run processed.
    name: 'fund reconciliation missing inputs',
    question: 'On the Halyard Senior Credit Fund II reconciliation, which administrator or agent marks are missing for the Q3 close, has anyone filled any in by hand, and which pack file did the last review run process?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // The Agent review tab: findings the agent raised beyond the checks, the lane of each suggestion, and the ties it verified.
    name: 'fund reconciliation agent review',
    question: 'On the Halyard Senior Credit Fund II reconciliation, what did the agent raise beyond the checks, which ties did it verify and against what, and what still needs a person rather than a batch confirmation?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // The Certification tab: the four sign-off points with their owners, the gate's criteria, who submitted the review and what was decided.
    name: 'fund reconciliation certification',
    question: 'For the Halyard Senior Credit Fund II close, which sign-off point is it at, who is the controller and the approver, has the review been submitted for certification, and which of the standard\'s criteria is not yet met?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // The Position roll-forward tab: our build-up from the transactions on file beside the administrator's, column by column.
    name: 'fund reconciliation roll-forward from transactions',
    question: 'On the Halyard Senior Credit Fund II reconciliation, does our position roll-forward built from the transactions agree with the administrator\'s? Which positions differ, in which column, and which have no transactions on file?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // A standalone page: a fund set up in Accounting is covered, listed under alsoOn. Needs Halyard set up there.
    name: 'accounting',
    question: 'What is the daily P&L on Halyard Senior Credit Fund II this month in Accounting, and is its ledger locked up to date?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The Fund tab's Cap table: borrowings, equity by owner and planned sell-downs, read from Financing, Capital and Structure.
    name: 'accounting cap table',
    question: 'Who owns Halyard Senior Credit Fund II, what share of its equity does each owner hold, how much debt ranks ahead of them, and is any sell-down still planned?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // A position the engine keeps: its P&L build and accrual terms in the book that keeps it.
    name: 'accounting position',
    question: 'In Accounting, how was the P&L on the Bluewater Marine position built this month: what accrued, what was received, and what rate is it accruing at?',
    recordName: 'Bluewater Marine',
    expectSurface: true,
    surfaceName: 'Accounting: position',
  },
  {
    // A facility (security) that kept positions hang off: total accrual, contracts, assets and liabilities.
    name: 'accounting facility',
    question: 'What is the total interest accrued on the Bluewater Marine loan facility across our funds, and is anything open against it?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // The landing view of a book: its GAV story and each position's contribution (the Overview tab).
    name: 'accounting gav story',
    question: 'In Accounting, how did the GAV of Halyard Senior Credit Fund II move this month, and which positions contributed most to its P&L?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The landing view of a facility: its economics, the contract in force and its key activity across holders.
    name: 'accounting facility economics',
    question: 'In Accounting, what is our share of the Bluewater Marine loan facility, what rate is it on, and were there any paydowns or contract rolls this month?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // The Schedule tab: the principal to come, the kind of schedule and what a prepayment changed.
    name: 'accounting facility schedule',
    question: 'In Accounting, what principal is still scheduled to come on the Bluewater Marine loan facility, is it a bullet or amortizing, and has any prepayment changed the schedule?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // The Global tab: the whole facility for every lender, our share of it and the share held outside the platform.
    name: 'accounting facility global',
    question: 'In Accounting, how big is the whole Bluewater Marine loan facility across every lender, what share do our funds hold, and how much is held outside by other lenders?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // The Positions tab: par from the whole facility down to each of our books and the share held outside, over the period.
    name: 'accounting facility positions global to held',
    question: 'In Accounting, how did par on the Bluewater Marine loan move this quarter for the whole facility, for each of our books and for the other lenders, and did our share of it change?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // The facility's stories: what to resolve, the par break against the agent and its likely cause, and how the receivable rolls.
    name: 'accounting facility stories',
    question: 'In Accounting, what needs resolving on the Bluewater Marine loan facility, why does our par differ from the agent, and how did its interest receivable roll this month?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // The book's stories: what changes the numbers, the NAV bridge, the close checklist, and what missing borrowing terms are worth.
    name: 'accounting fund stories',
    question: 'In Accounting, how did NAV of Halyard Senior Credit Fund II move this year, what stops us locking it, and what would interest on its credit facility cost if it had a rate?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The statement suite: assets and liabilities, operations, changes in net assets and the schedule of investments.
    name: 'accounting fund statements',
    question: 'In Accounting, what are total assets, total liabilities and net assets on the statement of assets and liabilities of Halyard Senior Credit Fund II, and is the period closed?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The book's statements are laid out in the NAV chart's lines, each with the accounts under it.
    name: 'accounting statement lines',
    question: 'In Accounting, on the statement of operations of Halyard Senior Credit Fund II, which accounts add into the management fee line, and is any account on no statement line?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The fund's full NAV statement on the Statements tab: the Reconciliation page's, administrator against ours.
    name: 'accounting nav statement',
    question: 'In Accounting, on the full NAV statement of Halyard Senior Credit Fund II, what are net assets per the administrator and per our own figures, and which lines show a variance?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // A position's stories in the facility's arc: what changes its numbers, its accrual terms and its ledger.
    name: 'accounting position stories',
    question: 'In Accounting, what needs resolving on the Bluewater Marine position, what is it accruing on, and does its trial balance tie?',
    recordName: 'Bluewater Marine',
    expectSurface: true,
    surfaceName: 'Accounting: position',
  },
  {
    // Close order: the family of entities joined by holdings, the ones held first, and what each waits on.
    name: 'accounting close order',
    question: 'In Accounting, which entities do I have to lock before I can close Halyard Senior Credit Fund II this month, and what is each one waiting on?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // Funds list: each fund's strategy and the family (master, feeders, blockers) it belongs to.
    name: 'accounting funds by strategy and family',
    question: 'In Accounting, which funds are in the direct lending strategy, and which feeders and blockers belong with Halyard Senior Credit Fund II?',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // GL feed: what waits to go to the general ledger kept elsewhere, what is not mapped, and each batch's standing.
    name: 'accounting gl feed',
    question: 'In Accounting, which accounts of Halyard Senior Credit Fund II are not mapped to our general ledger yet, and has the last journal batch been acknowledged?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // Administrator pack: the period's files for a third-party administrator, whether it is final, rows and control totals.
    name: 'accounting administrator pack',
    question: 'In Accounting, is the administrator pack for Halyard Senior Credit Fund II final for this period, and how many transactions does it hold?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // Consolidated: the fund and the entities it controls added up, eliminations, and outside owners' part.
    name: 'accounting consolidated view',
    question: 'In Accounting, what are the consolidated net assets of Halyard Senior Credit Fund II with its blocker added in, and how much belongs to outside owners?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // Capital accounts: each owner's account rolled from opening to closing, and whether the period's allocation is kept.
    name: 'accounting capital account statement',
    question: 'In Accounting, what is each investor\'s closing capital account balance in Halyard Senior Credit Fund II, and has this month\'s result been allocated to them yet?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // Fees and carry: the period's management fee by owner and the carry accrued on the waterfall.
    name: 'accounting fees and carry',
    question: 'In Accounting, what carried interest has Halyard Senior Credit Fund II accrued, and which waterfall tier does it come from?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The waterfall, investor by investor across the closes: what each came in at, its preferred return and its carry.
    name: 'accounting waterfall by investor',
    question: 'In Accounting, which close did each investor in Halyard Senior Credit Fund II come in at, and how much preferred return is outstanding and carry earned on each investor\'s own waterfall?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The owners: each investor's commitment, called, unfunded and what is receivable or payable.
    name: 'accounting capital accounts',
    question: 'In Accounting, how much of each investor\'s commitment to Halyard Senior Credit Fund II has been called, and what is still unfunded or receivable?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The structure: what a fund holds in other entities, by which method, and the period's pickup.
    name: 'accounting structure and pickup',
    question: 'In Accounting, which entities does Halyard Senior Credit Fund II hold, by what method, and what equity pickup is still to book this month?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The fund book: who keeps each part, and our NAV proved against the administrator's ledger.
    name: 'accounting fund book nav proof',
    question: 'In Accounting, does our NAV for Halyard Senior Credit Fund II tie to the administrator\'s, and which accounts hold the difference?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // Journals booked by hand and where each stands.
    name: 'accounting manual journals',
    question: 'In Accounting, which manual journals on Halyard Senior Credit Fund II are waiting for approval, and who entered them?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The book's ledger views: the trial balance in the chart's order, the fair value roll-forward and the tax lots.
    name: 'accounting trial balance and roll-forward',
    question: 'In Accounting, does the trial balance for Halyard Senior Credit Fund II balance this month, and how did its investments roll from opening to closing fair value?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // A position's tax lots: holding period, amortized cost, the relief method in force.
    name: 'accounting tax lots',
    question: 'In Accounting, what tax lots does the Bluewater Marine position hold, how long has each been held, and which lot would a sale relieve first?',
    recordName: 'Bluewater Marine',
    expectSurface: true,
    surfaceName: 'Accounting: position',
  },
  {
    // A position's FX and fee figures: the FX gain group on its Balances tab, the lot's currency and redemption, deferred fee income.
    name: 'accounting fx and fees',
    question: 'In Accounting, how much FX gain or loss did the Bluewater Marine position book this month, and is its up-front fee accreting into the cost of the lot?',
    recordName: 'Bluewater Marine',
    expectSurface: true,
    surfaceName: 'Accounting: position',
  },
  {
    // The book's Financing tab: each facility's balance, rate, interest expense, payable and sweep, tied to 2200 and 2210.
    name: 'accounting borrowings',
    question: 'In Accounting, how much does Halyard Senior Credit Fund II owe on its subscription facility this month, at what rate, and how much interest expense has it accrued?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // A facility's Accrual terms with a unitranche split: the first-out share and spread, and each holder's piece.
    name: 'accounting unitranche split',
    question: 'In Accounting, is the Bluewater Marine loan split into first-out and last-out pieces, and which piece does each of our funds hold?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // A position's Activity tab: each interest payment's accrued against received (the true-up).
    name: 'accounting interest true-up',
    question: 'In Accounting, was the last interest payment on the Bluewater Marine position paid in full, or is anything owed back or still owed?',
    recordName: 'Bluewater Marine',
    expectSurface: true,
    surfaceName: 'Accounting: position',
  },
  {
    // The book's Close tab: what the last run restated against the run before, and the backdated events behind it.
    name: 'accounting restated by',
    question: 'In Accounting, did the last run on Halyard Senior Credit Fund II restate any earlier days, by how much, and which backdated events caused it?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // The book read at an As Of and an earlier Known: read_surface passes both, and the tabs are the books as known then.
    name: 'accounting as known',
    question: 'In Accounting, what was the closing balance of each account for Halyard Senior Credit Fund II at 30 November 2026, as known at the end of 30 November, before anything booked since?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting',
  },
  {
    // A position's Activity and Journal: each line from a cash flow names that cash flow, its date and amount.
    name: 'accounting cash flow behind a line',
    question: 'In Accounting, which cash flows on the Bluewater Marine position are behind the payments it booked this month, and on what dates and for how much?',
    recordName: 'Bluewater Marine',
    expectSurface: true,
    surfaceName: 'Accounting: position',
  },
  {
    // A facility's Accrual terms: rate adjustments, the principal method and prepayments, and its discount policy.
    name: 'accounting facility principal method',
    question: 'In Accounting, what principal method and prepayment application does the Bluewater Marine loan facility use, is any default or step-up rate in force, and how is its discount amortized?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // A facility's Accrual terms for a bond: its coupon schedule (dated date, first and penultimate coupon, end-of-month rule) and settlement cycle.
    name: 'accounting facility coupon schedule',
    question: 'In Accounting, what are the coupon dates of the Bluewater Marine loan facility, which coupon period are we in, and how many days after the trade does a purchase settle and start accruing?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // A position's book tabs, kept to its lines: Daily P&L and the Trial balance of the accounts it posts to.
    name: 'accounting position ledger',
    question: 'In Accounting, what was the daily P&L on the Bluewater Marine position this month by cause, and which accounts does it post to with what closing balances?',
    recordName: 'Bluewater Marine',
    expectSurface: true,
    surfaceName: 'Accounting: position',
  },
  {
    // A facility's book tabs across its holders: Roll-forward, Transactions and Journal.
    name: 'accounting facility ledger',
    question: 'In Accounting, how did the Bluewater Marine loan facility roll from opening to closing fair value across our funds this month, and which transactions and journal entries hit it?',
    recordName: 'Bluewater Marine loan',
    expectSurface: true,
    surfaceName: 'Accounting: facility',
  },
  {
    // The Setup item, read with a book's id: the chart of accounts, posting rules and lot relief policy.
    name: 'accounting setup',
    question: 'In Accounting, which lot relief method does Halyard Senior Credit Fund II use on GAAP, and which account does accreted discount post to?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: setup',
  },
  {
    // The Setup item's Engine tab: whether the client's accounting engine is on, and whether cash waits for the bank.
    name: 'accounting engine',
    question: 'In Accounting, is the accounting engine on for the client that keeps Halyard Senior Credit Fund II, and does cash wait for the bank before it posts to Cash?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: setup',
  },
  {
    // A standalone surface: a fund with a NAV statement is covered, and the period now closing is read from fundRecClose.
    name: 'fund reconciliation',
    question: 'Where is the close for Halyard Senior Credit Fund II? Does the NAV tie to the administrator pack, and what breaks are still open?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // Rec inputs carries the pack intake: the workflow a submitted pack starts and the fund's review runs.
    name: 'fund reconciliation pack intake',
    question: 'On Reconciliation for Halyard Senior Credit Fund II, has the administrator pack been submitted, which workflow does submitting one start, and is a review run under way or waiting on a person?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reconciliation',
  },
  {
    // The Workflows item, read with a book's id: the Inbox (rolls due, negative accruals, overlaps, flags), each
    // workflow's steps (Approve lists bookings awaiting approval and the maker's drafts) and History with what
    // each rollback reversed and who approved each booking.
    name: 'accounting workflows',
    question: 'In Accounting workflows for Halyard Senior Credit Fund II, what does the Inbox say needs attention before a workflow, which contracts are due to roll, which bookings are awaiting approval, and which were rolled back and why?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: workflows',
  },
  {
    // The Journals item, read with a book's id: the Inbox (journals, schedules and fund postings waiting for
    // approval), New journal, Adjust a position, Upload, Recurring and History, every tab from journal-desk.ts.
    name: 'accounting journals',
    question: 'In Accounting journals for Halyard Senior Credit Fund II, which manual journals or fund postings are waiting for approval, which recurring journals are due, and how do I post an audit fee accrual to a specific account?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: journals',
  },
  {
    // The Agent notices item, read with a book's id: the Queue (notices read, matched to a facility and on their way
    // to a workflow draft), Add notices and Closed, every tab from notice-desk.ts.
    name: 'accounting agent notices',
    question: 'In Accounting agent notices for Halyard Senior Credit Fund II, which agent notices need review, which facility is each one for, and which are ready to become a paydown or contract roll draft?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: agent notices',
  },
  {
    // The New loan tab of the Workflows item: its Set up lists the funds a loan can go into; how a loan is booked
    // (pricing periods paid in cash or in kind, price as OID, fees, past interest and PIK) is in its howToRead.
    name: 'accounting new loan workflow',
    question: 'In Accounting workflows for Halyard Senior Credit Fund II, how do I book a new loan with a PIK toggle and an origination fee, and which funds can it go into?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: workflows',
  },
  {
    // The Global activity tab of the Workflows item (the posting a facility's Post activity opens in place): its
    // Set up lists the facilities and the activities; how an interest payment, a draw, a principal payment or a
    // fee is split over the funds and what journal entries Check shows is in its purpose and howToRead.
    name: 'accounting global activity',
    question: 'In Accounting workflows for Halyard Senior Credit Fund II, how do I post an interest payment or a principal draw across a facility, which activities can be posted, and how is the amount split over the funds that hold it?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: workflows',
  },
  {
    // The Inbox's Interest short and Interest unpaid rows, and the Write off interest and Non-accrual tabs: what is
    // still owed on each payment, and how a write-off, reserve or non-accrual posts (their howToRead).
    name: 'accounting interest short or unpaid',
    question: 'In Accounting workflows for Halyard Senior Credit Fund II, which interest payments came in short or unpaid, how much is still owed, and what happens if I write one off or put the position on non-accrual?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Accounting: workflows',
  },
  {
    // The New records page (/onboarding): how a new deal is set up for a company on file, and what it must give.
    name: 'onboarding new deal',
    question: 'How do I set up a new deal for Osprey Cold Chain Holdings with a first lien tranche, and which fields are required?',
    recordName: 'Osprey Cold Chain Holdings',
    expectSurface: true,
    surfaceName: 'New records',
  },
  {
    // The New records page, Unfinished tab: onboardings created with gaps or kept as drafts, and what each still needs.
    name: 'onboarding unfinished',
    question: 'Which onboardings are still unfinished, and what is left to give on the one for Osprey Cold Chain Holdings?',
    recordName: 'Osprey Cold Chain Holdings',
    expectSurface: true,
    surfaceName: 'New records',
  },
  {
    // Compliance, Results tab: the tests and limits of one entity for each rule of its type (here a credit facility), its tests first.
    name: 'compliance results',
    question: 'In Compliance, what obligor and industry concentration limits does the Funding I senior secured revolver apply, and is either rule breached?',
    recordName: 'Funding I senior secured revolver',
    expectSurface: true,
    surfaceName: 'Compliance',
  },
  {
    // Documents, a standalone and client-wide page: a record with a document linked to it is covered and listed
    // under alsoOn, read with that record chosen under Record. Its Library tab lists the record's documents, types and dates.
    name: 'documents library',
    question: 'In Documents, which documents do we hold for Halyard Senior Credit Fund II, of what types and dates, and are they all ready to search?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Documents',
  },
  {
    // Document analysis, standalone: a record with an analyzed agreement linked to it (as its borrower or deal) is
    // covered and read for the newest analyzed document. Scorecard gives the score, caps, variance and leakage.
    name: 'document analysis scorecard',
    question: 'How does the Halyard Senior Credit Fund II credit agreement score against our house playbook, and which protections are short of it?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Document analysis',
  },
  {
    // The same surface's Negotiation tab, read by name: the rubric's recommended changes and precedent clauses.
    name: 'document analysis negotiation',
    question: 'What should we push for in the Halyard Senior Credit Fund II credit agreement to lift its score, and where have stronger terms been used?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Document analysis',
  },
  {
    // The Data Fabric pop-out under Tools > Domains, a standalone and client-wide surface: any record with a link is covered,
    // listed under alsoOn. Its Data Fabric tab holds the sources behind the records and the links by relationship and date,
    // each relationship with its ends (one or many, drawn as an arrow or a split end) and whether it is declared both ways.
    name: 'data fabric',
    question: 'In the data fabric around Halyard Senior Credit Fund II, which sources supply its values, what does it link to and which of those links are many to one, and how many links began in the latest quarter?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Data Fabric',
  },
  {
    // Performance, a firm-wide surface: a fund is covered and listed under alsoOn, measured over its family. With the fund
    // chosen, the Funds tab holds the deals behind its gross return, the net basis, and gross to net over the same dates
    // (gross measured to the last LP statement, netRunsTo / grossIrrToNetEnd).
    name: 'performance fund',
    question: 'On the Performance page, which deals drove Cascade Credit Opportunities II\'s gross return, and how far below gross is its net once both run to the same date?',
    recordName: 'Cascade Credit Opportunities II',
    expectSurface: true,
    surfaceName: 'Performance',
  },
  {
    // Performance Overview scoped to a family (scope= picked in its tree; read_surface reads the fund's family that way):
    // where the gain came from is each deal's share of that family's own gain, not the firm's.
    name: 'performance family overview',
    question: 'On the Performance overview for Meridian Direct Lending IV, which deals gave the family most of its gain, and what is its own gross and net IRR?',
    recordName: 'Meridian Direct Lending IV',
    expectSurface: true,
    surfaceName: 'Performance',
  },
  {
    // Performance Portfolio: byFund is vehicle > deal > security, each security measured on its own (TRANCHE_FUND);
    // bySector is sector > deal > security (SECTOR_DEAL / SECTOR_TRANCHE).
    name: 'performance portfolio securities',
    question: 'On the Performance portfolio for Cascade Credit Opportunities II, which security in each deal has the highest gross IRR, and how does the term loan compare with the delayed draw term loan?',
    recordName: 'Cascade Credit Opportunities II',
    expectSurface: true,
    surfaceName: 'Performance',
  },
  {
    // Performance Portfolio measured over the Overview's pick (scope=; read_surface reads the fund's family): only deals with
    // a measured position are listed, total ties to Overview, deals with nothing put in are under notMeasured.
    name: 'performance portfolio scope',
    question: 'On the Performance portfolio for Meridian Direct Lending IV, which deals are measured, does the total tie to the overview, and which deals on file had nothing put in?',
    recordName: 'Meridian Direct Lending IV',
    expectSurface: true,
    surfaceName: 'Performance',
  },
  {
    // Performance Income: ledger income by accounting basis for the fund's family (Halyard keeps Cash and GAAP books).
    // rows by deal (or fund/sector) carry each basis's total, the difference and why (OID accreted on GAAP vs realized on Cash).
    name: 'performance income by basis',
    question: 'On the Performance page, how much OID and discount accretion has Halyard Senior Credit Fund II booked on GAAP versus Cash, and which deals make the two bases differ?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Performance',
  },
  {
    // Performance Investors: every fund is counted, none held out. Halyard Senior Credit Fund II has one LP statement on
    // file, which opens with a balance: its net opens with that balance at the start of the quarter (first statement on file).
    name: 'performance investors first statement',
    question: 'On the Performance investors tab, what net TVPI and IRR do Halyard Senior Credit Fund II\'s investors show, and why does its net start at its first statement rather than inception?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Performance',
  },
  {
    // Investor Capital tab: every quarter is also split by fund; read_surface returns byFund for the tab and each quarter.
    name: 'investor capital by fund',
    question: 'How much has Northgate Teachers\' Retirement paid in and got back from each fund it is in, and which fund drove its biggest quarter of contributions?',
    recordName: 'Northgate Teachers\' Retirement',
    expectSurface: true,
    surfaceName: 'Investors',
  },
  {
    // The loan surface: a security with a lien opens on it. Spread to maturity and credit marks are on its Risk tab.
    name: 'security loan',
    question: 'What spread is the Atlas Industrial Controls first lien term loan earning at its current price, and is anything wrong with its credit?',
    recordName: 'Atlas Industrial Controls first lien term loan',
    expectSurface: true,
    surfaceName: 'Loan',
  },
  {
    // The bond surface (sample records, supabase/seed/security_surface_sample.sql): yield and duration on its Risk tab.
    name: 'security bond',
    question: 'What is the yield to maturity and modified duration of the Northbridge Energy 8.125% Notes 2029, and how much would our holding lose on a one basis point move?',
    recordName: 'Northbridge Energy 8.125% Notes 2029',
    expectSurface: true,
    surfaceName: 'Bond',
  },
  {
    // The equity surface (sample records): volatility, drawdown and ownership on its Risk tab.
    name: 'security equity',
    question: 'How volatile has Lumenfield Software common stock been, and what share of the company do our funds own?',
    recordName: 'Lumenfield Software common stock',
    expectSurface: true,
    surfaceName: 'Equity',
  },
  {
    // The fund interest surface (sample records): NAV statements, look-through and NAV carried to today.
    name: 'security fund interest',
    question: 'Does the latest Granite Peak Partners Fund VII statement add up, what is our interest worth today, and what does the fund own underneath?',
    recordName: 'Granite Peak Partners Fund VII, L.P. (LP interest)',
    expectSurface: true,
    surfaceName: 'Fund interest',
  },
  {
    // The bond surface's Valuation tab: a DCF of the projected coupons and principal against the mark.
    name: 'security bond valuation',
    question: 'On a DCF, what is the Northbridge Energy 8.125% Notes 2029 worth per 100 against its mark, and what spread is it discounted at?',
    recordName: 'Northbridge Energy 8.125% Notes 2029',
    expectSurface: true,
    surfaceName: 'Bond',
  },
  {
    // The fund interest surface's Valuation tab: Takahashi-Alexander calls, distributions and value against NAV.
    name: 'security fund interest valuation',
    question: 'Using the Takahashi-Alexander model, what is our Granite Peak Partners Fund VII interest worth against its NAV, and how much is still to be called?',
    recordName: 'Granite Peak Partners Fund VII, L.P. (LP interest)',
    expectSurface: true,
    surfaceName: 'Fund interest',
  },
  {
    // The investor surface's Waterfall tab: each fund's European waterfall run for this investor, from the same build as Fund > Waterfall.
    name: 'investor waterfall',
    question: "How would Northgate Teachers' Retirement get its capital back in Halyard Senior Credit Fund II: how much carry does it bear and what would it receive on a liquidation today?",
    recordName: "Northgate Teachers' Retirement",
    expectSurface: true,
    surfaceName: 'Investor surface',
  },
  {
    // The investor surface's Campaigns tab: the CRM raises the investor is in, its stage and target, and the tagged activity timeline.
    name: 'investor campaigns',
    question: "Which fundraising campaigns is Northgate Teachers' Retirement in, what target have we set for it, and what happened with it most recently?",
    recordName: "Northgate Teachers' Retirement",
    expectSurface: true,
    surfaceName: 'Investor surface',
  },
  {
    // The asset-backed surface (sample records, supabase/seed/abs_structured_sample.sql): next payment on Overview / Cashflows.
    name: 'security abs next payment',
    question: 'When is the next payment on our Merrow Residential Mortgage Trust 2025-1 Class M-1 notes, how much of it is interest and principal, and what do we get through maturity?',
    recordName: 'Merrow Residential Mortgage Trust 2025-1 Class M-1',
    expectSurface: true,
    surfaceName: 'Asset-backed',
  },
  {
    // The asset-backed surface's Structure and Collateral tabs: the capital stack, OC test and collateral assumptions.
    name: 'security abs structure',
    question: 'How much credit enhancement sits under the Harrow Point CRE CLO 2026-FL1 Class C notes, is the OC test passing, and what prepayment and default rates is the collateral projected at?',
    recordName: 'Harrow Point CRE CLO 2026-FL1 Class C',
    expectSurface: true,
    surfaceName: 'Asset-backed',
  },
  {
    // The private equity surface (sample records, supabase/seed/pe_investment_sample.sql): the class's place in the stack.
    name: 'security pe cap table',
    question: 'What is the Corvane Industrial Software Series A Preferred worth at the mark, what is our fully diluted ownership, and how much debt sits ahead of it?',
    recordName: 'Corvane Industrial Software Series A Preferred',
    expectSurface: true,
    surfaceName: 'Private equity',
  },
  {
    // The private equity surface's Valuation tab: the class through the waterfall now and at the exit.
    name: 'security pe valuation',
    question: 'What are Corvane Industrial Software Common Units worth through the waterfall per unit against the mark, and what does the exit pay them at a multiple one turn lower?',
    recordName: 'Corvane Industrial Software Common Units',
    expectSurface: true,
    surfaceName: 'Private equity',
  },
  {
    // The deal page's Waterfall and Equity cashflows tabs: cash down the stack at each event, the bridge taken out by the term loan.
    name: 'deal pe waterfall',
    question: 'On the Pellridge Veterinary Partners buyout, what happens to the sponsor bridge when the term loan takes it out, what does each class get at the exit, and what does each of our vehicles put in and get back?',
    recordName: 'Pellridge Veterinary Partners buyout',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The deal page's Exit tab: explicit equity vs all-funds returns, holder cost/MOIC and the multiple x EBITDA grid.
    name: 'deal pe exit sensitivity',
    question: 'On the Pellridge Veterinary Partners buyout, what are the equity and all-funds MOIC and IRR at the 13.5x exit, what cost basis and total MOIC does each holder show, and how do the equity returns change across exit multiples and exit EBITDA levels?',
    recordName: 'Pellridge Veterinary Partners buyout',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The deal page's Waterfall tab: each class at book against what the waterfall pays it now.
    name: 'deal pe classes at book',
    question: 'On the Corvane Industrial Software buyout, what does each class stand at on the books against what the waterfall pays it now, and which classes are worth a multiple of book?',
    recordName: 'Corvane Industrial Software buyout',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The deal page's Capital structure tab on a credit deal: the shared cap stack in its Credit lens.
    name: 'deal credit capital structure',
    question: 'On Project Brightwater, what does the cap stack at the latest statement period show for attachment, detachment, leverage through each level and the equity cushion below debt?',
    recordName: 'Project Brightwater',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // On a private equity deal the Capital structure tab is the same shared cap stack, with the Equity lens
    // default and the ownership/waterfall blocks; the other PE tabs follow (PRIVATE_EQUITY experience).
    name: 'deal pe cap table',
    question: 'On the Pellridge Veterinary Partners buyout, how is the cap table split between our funds, the founder and management, and how much does each of our vehicles fund at closing?',
    recordName: 'Pellridge Veterinary Partners buyout',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // On a private equity deal the Capital structure tab uses the shared stack model: periods over time, Equity lens, holders.
    name: 'deal pe capital structure',
    question: 'Walk me through the Corvane Industrial Software capital structure over time: each class from the term loan down to the incentive units, leverage through the debt, and our funds\' fully diluted share.',
    recordName: 'Corvane Industrial Software buyout',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    name: 'many records',
    question: 'How many active funds do we have, by strategy?',
    expectSurface: false,
  },
];
