import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'investors',
  title: 'Investor surface',
  description: 'Each investor across every fund it is in: commitments, capital called and returned, returns by strategy, its waterfall in each fund, look-through, capital account statements and the fundraising campaigns it is in.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['INVESTOR', 'INVESTOR_COMMITMENT', 'CAPITAL_ACCOUNT', 'FUND', 'CAPITAL_ACTIVITY', 'POSITION', 'SECURITY', 'ISSUER', 'FUNDRAISE', 'RAISE_INVESTOR'],
  guide: {
    summary: "Each investor across every fund it is in: commitments, capital called and returned, returns by strategy, how it gets its capital back through each fund's waterfall, what it holds looked through, its capital account statements, and the fundraising campaigns it is in.",
    tasks: [
      { title: "Look at one investor", steps: ["Choose the investor.", "Narrow to one strategy or fund with All strategies and All funds.", "Choose Undo beside the tabs to take back the last profile change, or Open the record for its full record.", "Choose Investor pipeline in the breadcrumb at the top to go back to every investor."] },
      { title: "See an investor's capital activity fund by fund", steps: ["Choose the investor and open the Capital tab.", "Choose one or more fund buttons above the chart to keep only those funds; All funds clears the pick. Each fund keeps its colour, and the bars stack by fund.", "By fund, to date totals each fund's Contributions, Distributions and Net cash.", "In By quarter, choose the arrow beside a quarter (or click its bars) to open it fund by fund."] },
      { title: "See what an investor holds underneath", steps: ["Open the holdings. Looked through shows the investor's share of each fund's positions."] },
      { title: "Check a net IRR in Excel", steps: ["Right-click any Net IRR. The panel lists every cash flow it is solved from, in date order, ending with the NAV left.", "Select Copy for Excel and paste into cell A1.", "Enter the =XIRR formula the panel shows."] },
      { title: "See the fundraising campaigns an investor is in", steps: ["Choose the investor and open the Campaigns tab.", "Pick a campaign under Campaigns. Where the investor stands shows its stage, the target we set for it, what it has indicated or committed and where the campaign stands.", "Read the Timeline: activity tagged to the campaign and with the investor, and each change to its stage, target and amount, newest first.", "Choose Open the campaign in the CRM to change the stage, target or amount, or to tag activity to the campaign."] },
      { title: "See how an investor gets its capital back", steps: ["Choose the investor and open the Waterfall tab.", "The figures across the top add up the funds whose waterfall runs for the investor.", "Pick a fund under Funds to see its tiers for the investor (return of capital, preferred return, catch-up, split), what it would receive, the carry it bears, and each contribution and return under Capital in and out.", "A fund that is not run says why. Choose Open in Accounting for the fund's own waterfall."] },
      { title: "Add a prospective investor", steps: ["Open the Investor pipeline, enter the Firm name and size, and save."] },
      { title: "See where an investor stands on KYC", steps: ["Choose the investor. The ribbon shows KYC, Risk and Next review; a red line under it says why the investor is on hold.", "Open the KYC tab, choose Cases, and pick a case under Cases to see its requirements and decision.", "Right-click KYC or a risk score to see how it is worked out."] },
      { title: "Check who owns and controls an investor", steps: ["Choose the investor, open the KYC tab and choose Parties.", "Pick a party under Ownership and control to see its identity, roles and screening. ★ marks a beneficial owner."] },
      { title: "Decide a screening match", steps: ["Choose the investor, open the KYC tab and choose Alerts, or open Review queue and select Review on a match.", "Pick the match under Screening matches. Our record and the list record are set side by side; Compared says where they agree.", "If no review is open, select Start a review (or Set up the review the first time). The screening reviewer proposes a disposition.", "Choose the Disposition, give the Reason, and select Approve. A sanctions match needs the number of approvers the policy sets, and the person who started the review cannot approve it."] },
      { title: "See what waits on a KYC decision", steps: ["Open Review queue beside Investor pipeline.", "Matches and alerts come first, then open cases, reviews coming due and evidence expiring.", "Select Review or Open on a row to work it on the investor's page."] },
      { title: "Decide an AML alert", steps: ["Choose the investor, open the KYC tab and choose Alerts, or open Review queue and select Open on a monitoring alert.", "Pick the alert under Monitoring alerts. What was seen says what the rule flagged.", "Select Start a review (or Set up the KYC workflows the first time). An agent proposes clearing or escalating it, and a person decides in Workflows. Filing a report is the MLRO's decision alone."] },
      { title: "List every investor's KYC standing", steps: ["Open KYC register beside Review queue.", "Select a Standing or Risk chip to keep only those investors, or filter under any column header.", "Right-click a standing, ownership, UBO, screening or open-items figure to see how it is worked out. Export through the grid."] },
      { title: "Onboard or refresh an investor's KYC", steps: ["Open Workflows and choose Start run on Investor KYC review, with the investor and the case type. The investor gets a form for its documents.", "The case appears on the investor's KYC tab with its requirements. Its approval sets the investor's KYC status, rating and next review; the status is never typed in by hand.", "KYC refresh opens a Periodic refresh case for every investor whose review is due."] },
    ],
    terms: [
      { term: "Unfunded", meaning: "Commitment not yet called." },
      { term: "TVPI", meaning: "Total value (distributed plus remaining) over paid in." },
      { term: "Net IRR", meaning: "The investor's annual return after fees and carry." },
      { term: "KYC standing", meaning: "Worked out from the investor's cases and screening: Cleared, In review, Refresh due, On hold or Not started. On hold stops calls and distributions." },
      { term: "Beneficial owner", meaning: "A person who owns at least the policy threshold of the investor through every chain, or who controls it." },
      { term: "On hold", meaning: "While an open, escalated or confirmed sanctions match stands on the investor or one of its parties, new calls, distributions, bank payments and commitments to it are refused." },
      { term: "Disposition", meaning: "What was decided on a screening match: false positive, true match or escalated. A true or escalated sanctions match keeps the investor on hold." },
      { term: "Campaign", meaning: "A fundraise in the CRM: its target, first close and the investors asked. The investor is in it through its company." },
      { term: "Target", meaning: "On Campaigns, what we are asking the investor for in a campaign (Our Ask in the CRM)." },
      { term: "Weighted", meaning: "The investor's amount (its target while that is zero) times its stage's probability." },
      { term: "Waterfall", meaning: "How a liquidation of the fund at net assets would pay the investor: capital back, the preferred return, the catch-up, then the split with carry." },
      { term: "Effective ownership", meaning: "The shares along each ownership chain multiplied together, added across chains." },
    ],
  },
};
