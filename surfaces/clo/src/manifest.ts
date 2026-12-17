import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'clo',
  title: 'CLO Manager',
  description: 'Every CLO vehicle: while it warehouses, its model portfolio against its fills (Model, Blended and Filled, each scored on every test) with reshaping; its indenture terms and tests with drill-down, collateral with the ratings the tests use, the headline quality and coverage measures, its Moody\'s matrix point, how they have drifted, the liabilities and payment-date waterfall, and the offered loans that would improve each CLO.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '2.6.0',
  // Opened from a CLO fund's page, which the fund surface rules hand to this surface.
  listed: false,
  domains: ['FUND', 'CLO_TRANSACTION', 'CLO_NOTE_CLASS', 'CLO_ACCOUNT', 'POSITION', 'SECURITY', 'ISSUER'],
  guide: {
    summary: "Every CLO vehicle in one place: whether it passes its indenture tests and by how much, its collateral and quality measures, how they have drifted, its liabilities and payment-date waterfall, and offered loans that would improve it.",
    tasks: [
      { title: "Compare a warehousing CLO's model with its fills", steps: ["Open the Model tab. A CLO in its warehouse or ramp-up period opens on it.", "Summary shows how far the fills have built the model, cost and price drift, and each KPI on the Model, Blended and Filled portfolios.", "Open Tests for every indenture test on each portfolio; Slipping marks a test that passes in the Model but not in Blended.", "Open Distribution and choose Split by to see where Blended is heavier or lighter than the Model."] },
      { title: "Reshape the model", steps: ["Open the Model tab, then Targets.", "Choose a target row. In the Reshape panel change Target par, Target price, Max price or Status (Dropped takes it out of the model).", "Choose Why, set From and type a Reason, then choose Apply change. A row marked Not in model has Add to model instead."] },
      { title: "Save or compare with a baseline", steps: ["Open the Model tab, Summary.", "Under Baselines type a name and choose Save baseline to keep the model as it stands now.", "Choose a baseline in Targets as at to read the targets as they were then, against today's fills and prices."] },
      { title: "Check a CLO's tests", steps: ["Choose the CLO.", "Open its tests. Each shows its value, the limit, the cushion left and whether it is Passing, a Warning or In breach.", "Choose a test to see what it is made of; right-click any figure for its sources."] },
      { title: "Find a loan in the collateral", steps: ["Open the Collateral tab. Holdings opens first.", "Type in Loan, obligor or group, or use the filter under a column header such as Industry or Flags."] },
      { title: "See the collateral by industry, rating, maturity or obligor", steps: ["Open the Collateral tab.", "Choose Industry, Moody's rating, Maturity or Obligor in the menu at the top of the tab.", "Sort by a column header; the total row adds up the rows the search and filters leave. Right-click a figure to see the holdings behind it."] },
      { title: "Compare what the CLOs hold", steps: ["Open the KPIs tab and scroll to Across every CLO. The other CLOs are read when the tab opens.", "Choose Industry, Moody's rating, Maturity or Spread in the menu under the heading; Measures goes back to the tests.", "Each cell is that bucket's share of the CLO's collateral par, this CLO first and shaded. Right-click a share to see the holdings behind it, and the Collateral par row for the par."] },
      { title: "Test a set of buys and sells on a CLO", steps: ["Open the Hypo tab.", "In the chat under Trades type each trade as @ and the security's name, then a par: @BrightwaterTLB $5M buys, @CedarHealthTLA -3M sells, @NorthgateTLB max buys the most the tests allow. Several at once are fine, separated by commas. Add at 99.5 after an amount to set a price. Press Enter to send.", "Pro forma shows whether the engine approves them together, the measures before and after, principal cash, collateral par and interest. Tests that move or fail lists each test they push into breach, cure or make worse. Book after the trades shows the industry and rating mix.", "The hypo is kept as you go. To keep several, choose New hypo, name it in the Hypo name box, and switch between them in the Hypo list; Delete removes the open one with its trades. Coming back to the CLO reopens the one you last changed.", "Change a par in the Par column, choose Max, Remove a trade, or Clear all. If a name fits several securities, choose the one you mean in Status. Type clear, undo or remove @Name in the chat to edit the list."] },
      { title: "Promote an idea into the hypo", steps: ["Open the Opportunities tab.", "In the Hypo column of a loan, change the par (it starts at the ticket) and choose Add, or choose Max to buy the most the tests allow.", "The loan then reads Buy or Max buy there. Choose Open Hypo to see the pro forma with it, or Remove to take it out."] },
      { title: "Classify an issuer differently for one CLO", steps: ["Open the Overrides tab. Overrides in force lists what this CLO's manager has already set, each beside the global value it replaces.", "Under Set an override choose the Issuer, the Attribute (Moody's industry is open to manager discretion) and the value This CLO reads, set From, type a Reason and choose Set override.", "Every test on this CLO, its pro forma, its Hypo and its reports read the manager's value from that date; other CLOs keep the global one. In Collateral the value is marked override, and right-click shows the global value, the reason and who set it."] },
      { title: "End an override", steps: ["Open the Overrides tab.", "Choose End on the override and confirm. This CLO reads the global value again from the As Of date; earlier dates keep the override."] },
      { title: "See what an offered loan would do", steps: ["Open the offered loans. Each shows the tests Before and After buying it, and its gain as a share of the cushion."] },
      { title: "Move a CLO to another Moody's matrix point", steps: ["Open the Matrix tab. Point in force shows the elected point and the book's WARF, spread and diversity against it.", "In the Matrix grid, green cells pass with today's book and the starred cell has the most WARF room. Choose a cell.", "Under Move to a point, set From and Reason, then choose Move to this point. The CLO's WARF, WAS and diversity limits change from that date; the old ones end the day before."] },
      { title: "See which rating a test uses for a loan", steps: ["Open the Collateral tab. The Used column shows the Moody's and S&P ratings the tests use, in bold where they differ from the facility rating.", "Right-click a rating used to see where it came from: the facility rating, else the corporate family or the other agency notched down, then a notch for a negative watch."] },
    ],
    terms: [
      { term: "Hypo", meaning: "A what-if set of buys and sells for one CLO, typed in a chat or promoted from an idea and scored together by the compliance engine's pro forma. Nothing is booked; the trades are kept by name for the CLO and scored again when opened." },
      { term: "Override", meaning: "A value the CLO's manager has set in place of the global one, for this CLO only: an issuer's Moody's industry is open to manager discretion. Every test, pro forma and report on the CLO reads it from its start date, and it is kept as known so an earlier date reads what stood then." },
      { term: "Model", meaning: "The CLO's planned portfolio while it warehouses: each target security with a target par and price, scored on its own." },
      { term: "Blended", meaning: "What is filled plus the rest of each target bought at today's price: where the CLO lands if the plan is finished now." },
      { term: "Filled", meaning: "What has been bought: the CLO fund's positions and its warehouse fund's." },
      { term: "Slipping", meaning: "A test that passes in the Model but not in Blended." },
      { term: "Cushion", meaning: "How far a test is from failing." },
      { term: "WARF", meaning: "Weighted average rating factor: the collateral's average credit quality. Higher is riskier." },
      { term: "Diversity", meaning: "How many independent obligors the collateral behaves like." },
      { term: "Matrix point", meaning: "The diversity score, spread and maximum WARF the manager has elected from the indenture's Moody's test matrix. The WARF, WAS and diversity tests are held to it." },
      { term: "Rating used", meaning: "The rating a test reads for a loan, worked out from the agencies' ratings by the indenture's notching rules. The rating factor and CCC flag follow it." },
    ],
  },
};
