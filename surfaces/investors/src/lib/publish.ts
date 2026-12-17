/**
 * What every view and tab tells the assistant, open or not (docs/SURFACE_TABS.md). The data is
 * built from the same records the screens draw, with the user's dates already applied, and
 * carries no ids that only the screen uses. Amounts are dollars.
 */
import type { SurfaceTabPayload, SurfacePaneSummary } from '@tapestrai/surface-sdk';
import type { InvestorKyc, KycCase, KycParty, KycQueue, KycRegister } from './kyc-types';
import { hitRows, queueLine } from './kyc-rows';
import type { InvestorCampaigns, InvestorWaterfall } from './campaigns';
import type { DocumentRow, Investor, Pipeline, PipelineRow, TabKey } from './types';

export type PublishKey = 'pipeline' | 'review' | 'register' | TabKey;

export const TAB_INFO: Record<PublishKey, { label: string; purpose: string; howToRead: string }> = {
  review: {
    label: 'Review queue',
    purpose: 'Everything across the investors that waits on a compliance decision: open screening matches and monitoring alerts, open KYC cases, reviews coming due and verified evidence about to expire.',
    howToRead: 'kind HIT is a screening match (sanctions first: it holds the investor), AML a monitoring alert, CASE an open case, REFRESH an investor whose next review is past or within the policy notice with no case open yet, EVIDENCE verified evidence expiring within 30 days. onHold counts investors whose standing is On hold. Dates are read at the As Of and Known dates.',
  },
  register: {
    label: 'KYC register',
    purpose: 'Every investor\'s KYC standing, for an audit or a regulator: standing, risk rating, when it was approved and is next due, ownership identified, beneficial owners verified, when it was last screened, open KYC items, and its FATCA and eligibility classifications.',
    howToRead: 'standing is worked out, not typed (On hold while an open or confirmed sanctions match stands, Refresh due once the next review has passed, In review while a case is open). rating is the approved rating; ratingApproved false means none is approved yet and it is the rating the score proposes. identifiedPct is the direct ownership recorded under the investor; ownershipGaps counts levels whose owners add up to under 100. beneficialOwnersVerified of beneficialOwners counts owners whose identity is verified. lastScreened is the newest screening of the investor or a beneficial owner; notScreened counts those with none. openItems adds open matches, open cases, unmet requirements on open cases and open AML alerts. Dates are read at the As Of and Known dates.',
  },
  pipeline: {
    label: 'Investor pipeline',
    purpose: 'Every investor with its profile, what it has committed, paid in and been paid back across the funds, the strategies it is in, and what is missing on it.',
    howToRead: 'Amounts are US dollars. Called, distributed and NAV come from each investment\'s latest capital account statement; where an investment has no statement on file they are its commitment share of the fund, and the investor is flagged as estimated. TVPI is NAV plus distributions over called. A strategy\'s percent is its share of that investor\'s commitment. "rows" are the investors the filters leave; "all" is every investor.',
  },
  investments: {
    label: 'Investments',
    purpose: 'One investor\'s commitments, fund vehicle by fund vehicle: commitment, called, unfunded, distributed, NAV, DPI, TVPI and net IRR, grouped by strategy and by vehicle role.',
    howToRead: 'Amounts are US dollars. source STATEMENT means the figures are from the capital account statement dated statementDate; ESTIMATE means no statement is on file and they are the commitment share of the fund\'s own calls, distributions and NAV. Vehicle role says how the investor is in the fund: main fund, parallel fund, feeder, co-invest vehicle or separate account. Net IRR is a yearly percent; it is blank when the statements on file start after the first contribution.',
  },
  capital: {
    label: 'Capital',
    purpose: 'What the investor paid in and was paid back each quarter across all its funds, running totals, and the NAV on the statements dated each quarter end.',
    howToRead: 'Amounts are US dollars. net is distributions less contributions: negative is cash paid in. byFund splits each quarter, and the whole tab, by fund; the quarter figures are those funds added up. statementNav adds only the funds with a statement dated that quarter end, so it is not the investor\'s whole NAV when a statement is missing. estimated means part of the quarter is a commitment share of a fund\'s own activity.',
  },
  waterfall: {
    label: 'Waterfall',
    purpose: 'How the investor gets its capital back in each fund it is in: the fund\'s European waterfall run for this investor on a liquidation at net assets at the As Of date (return of capital, preferred return, catch-up, then the split), what it would receive, the carry it bears, and why any fund is not run.',
    howToRead: 'Amounts are US dollars. A fund is run when its book keeps owners, one of them is this investor\'s record, its class pays carry and the carry terms are set; otherwise status says why (NO_BOOK, NO_OWNERS, NOT_AN_OWNER, PAYS_NO_CARRY, WAITING, PENDING while the books as known at Known are worked out). The figures are the same calculation as Accounting > Fund > Waterfall > Investor for the fund: distributable is the investor\'s share of a liquidation before carry (its capital account less carry already allocated, or net assets by capital put in less taken out when no accounts are kept); each tier takes what the tiers before it left; toInvestor is distributable less carry; carryPercentOfProfit of 20 means the catch-up has run in full. preferredOutstanding is the preferred return grown on its own contributions from each day it paid in, less what has been paid. netMultiple is (toInvestor plus returned) over contributed. totals add the funds run only. wholeFund is the same liquidation for every investor in the fund that pays carry. steps lists each contribution (positive) and return (negative) with the preferred return grown between them.',
  },
  lookthrough: {
    label: 'Look-through',
    purpose: 'The investor\'s share of what each of its funds holds, by fund, industry (the issuer\'s Moody\'s industry), instrument type and issuer.',
    howToRead: 'Amounts are US dollars. The share of a fund is the investor\'s commitment over the fund\'s total commitments; each holding\'s amount is that share of its fair value. coveragePct is the fund\'s holdings on file over its NAV: well under 100 means the fund\'s holdings are incomplete and the look-through is partial. A fund with no total commitments has no share and is left out.',
  },
  statements: {
    label: 'Statements',
    purpose: 'The capital account statements (PCAPs) on file for the investor, one per fund and period, whether each rolls forward, whether its document is on file, and which quarters are missing.',
    howToRead: 'Amounts are US dollars. A statement rolls when opening plus contributions, less distributions, plus profit or loss, carried interest and other movements equals closing. Carried interest is negative for a limited partner. missing lists quarter ends with no statement, from the first statement or the commitment date to the As Of date.',
  },
  structure: {
    label: 'Structure',
    purpose: 'How the investor is in each fund: the fund program, the vehicle it comes in through and its role, its share of that vehicle, and what is missing on the investor and its investments.',
    howToRead: 'sharePct is the commitment over the vehicle\'s total commitments. ownershipPct is what the latest statement says. A co-invest vehicle and a separate account sit under the same fund program as its main fund.',
  },
  campaigns: {
    label: 'Campaigns',
    purpose: 'The fundraising campaigns in the CRM the investor is in: for each, its stage, the target we set for it, what it has indicated or committed and its weighted amount, where the campaign stands against its own target and first close, and a timeline of the activity tagged to the campaign and with the investor, with each change to its stage, target and amount.',
    howToRead: 'Amounts are US dollars. A campaign is a FUNDRAISE record; the investor is in it through its company (a RAISE_INVESTOR record). target is Our Ask on that record; amount is Indicated or Committed, zero before soft circle. weighted is the amount (the target while the amount is zero) times the stage\'s probability on the campaign stage list. campaignSoFar.indicated adds every investor\'s amount at soft circle, committed and closed; pctOfTarget is that over the campaign\'s target. The timeline holds an email, meeting, call, note or task only when it is both tagged to the campaign (or to the investor\'s place in it) and with the investor, its company or a person at it; untaggedTouches counts touches with the investor tagged to none of its campaigns. Changes are the recorded values of stage, target and amount by the day each took effect, on or before the As Of date and known at Knowledge. done campaigns are closed or stopped.',
  },
  kyc: {
    label: 'KYC',
    purpose: 'The KYC tab opens on Cases, with Alerts and Parties beside it. The investor\'s KYC standing, its risk rating and how it is scored, and its KYC cases (onboarding, periodic refresh, trigger review), each with the documents and checks it requires and how far they are met.',
    howToRead: 'standing is worked out, not typed: On hold while an open, escalated or confirmed sanctions match stands on the investor or one of its parties (calls, distributions, payments and new commitments are refused), Refresh due once the next review date has passed, In review while a case is open, Cleared once a case is approved. riskScore is the sum of each factor\'s points; the policy\'s bands turn the score into Low, Medium or High, and a prohibiting factor makes it Prohibited whatever the score. A requirement is met when Verified or Waived; Received still waits for a reviewer; Expired is past its expiry at the As Of date. A case run by the fund administrator is for one fund only.',
  },
  alerts: {
    label: 'Alerts',
    purpose: 'A view inside the KYC tab (choose Alerts). Screening matches on the investor and its parties, each list record set beside ours field by field with the screening reviewer\'s proposal and who decided it and why; and AML monitoring alerts on its money movements, with what the rule saw and how each was decided.',
    howToRead: 'A match is Open until decided as a false positive, a true match or escalated; an open or escalated sanctions match puts the investor On hold. compared gives, per field (name, born, nationality, residence), whether the list record agrees with ours, partly agrees, differs, or cannot be compared because one side holds nothing. approvalsNeeded is the client policy for that list type; the person who started a review cannot approve it. An AML alert is Open until cleared or escalated in the AML alert review; Reported means a suspicious activity report was filed, a decision for the MLRO alone. Whether or when a report was filed is never published here. Personal details (birth dates, identity numbers) are never published here.',
  },
  parties: {
    label: 'Parties',
    purpose: 'A view inside the KYC tab (choose Parties). Who stands behind the investor: its owners layer by layer with their effective ownership, who controls it, who signs for it, who counts as a beneficial owner, and each party\'s verification and latest screening.',
    howToRead: 'directPct is the share one party holds of the next; effectivePct multiplies the shares along each chain and adds the chains. A beneficial owner holds at least the policy threshold effectively (lower for a high-risk investor), or controls the investor; when nobody does, a senior managing official is named instead. identifiedPct is how much of the investor\'s ownership is traced to named parties; a gap is ownership not yet traced. Personal details (identity numbers, birth dates, addresses) are never published here.',
  },
};

const round = (value: number | null | undefined, digits = 2) => (value == null || !Number.isFinite(value) ? null : Math.round(value * 10 ** digits) / 10 ** digits);

function pipelineRow(row: PipelineRow, owners: Record<string, string>) {
  const p = row.profile;
  const t = row.totals;
  return {
    investor: p.name,
    type: p.typeLabel, domicile: p.domicileLabel, taxStatus: p.taxStatusLabel,
    assets: p.aum, privateMarketsTargetPct: p.pmTargetPct, investorSince: p.since, kyc: p.kycStatusLabel, consultant: p.consultant || null,
    coveredBy: owners[p.id] || null,
    investments: t.investments,
    strategies: row.strategies.map((group) => ({ strategy: group.label, commitment: group.commitment, sharePct: round(group.sharePct, 1) })),
    vehicles: row.roles.map((group) => group.label),
    commitment: t.commitment, called: t.called, unfunded: t.unfunded, distributed: t.distributed, nav: t.nav,
    tvpi: round(t.tvpi), dpi: round(t.dpi),
    estimatedInvestments: t.estimatedInvestments, statementsNotOnFile: t.missingStatements,
    missing: row.gaps,
  };
}

export function buildTabs(args: {
  pipeline: Pipeline | null;
  /** The investors the filters on the pipeline leave. */
  shown: PipelineRow[] | null;
  owners: Record<string, string>;
  /** The investor that is open, when one is. */
  investor: Investor | null;
  /** True while an investor is chosen and its figures are still loading. */
  investorChosen: boolean;
  documents: DocumentRow[] | null;
  /** The investor's KYC records; null when the user may not read KYC. */
  kyc: { data: InvestorKyc | null; failed: string | null } | null;
  /** Everything waiting on a KYC decision; null when the user may not read KYC. */
  queue: { data: KycQueue | null; failed: string | null } | null;
  /** Every investor's KYC standing; null when the user may not read KYC. */
  register?: { data: KycRegister | null; failed: string | null } | null;
  /** The open investor's campaigns and its waterfall by fund; data null while loading. Left out, they read as not loaded yet. */
  campaigns?: { data: InvestorCampaigns | null; failed: string | null } | null;
  waterfall?: { data: InvestorWaterfall | null; failed: string | null } | null;
}): Record<PublishKey, SurfaceTabPayload> {
  const { pipeline, investor, documents } = args;
  const tab = (key: PublishKey, data: Record<string, unknown> | null): SurfaceTabPayload => ({ ...TAB_INFO[key], data });
  // With no investor open the investor tabs have nothing to show: say that, rather than read as still loading.
  const closed = { note: 'No investor is open. Open one from the investor pipeline to see this tab.' };
  const detail = (key: TabKey, build: (open: Investor) => Record<string, unknown>) => tab(key, investor ? { investor: investor.profile.name, asOf: investor.asOf, ...build(investor) } : args.investorChosen ? null : closed);

  // KYC records are restricted. Without kyc.read the tabs are not shown, and the assistant hears why rather than nothing.
  const kycTab = (key: 'kyc' | 'alerts' | 'parties', build: (kyc: InvestorKyc) => Record<string, unknown>) => {
    if (!args.kyc) return tab(key, { note: 'KYC records need the permission to read KYC; this user does not have it, so the tab is not shown.' });
    if (!investor && !args.investorChosen) return tab(key, closed);
    if (!args.kyc.data) return tab(key, args.kyc.failed ? { note: `The KYC records could not be read: ${args.kyc.failed}` } : null);
    return tab(key, { investor: args.kyc.data.investorName, asOf: args.kyc.data.asOf, ...build(args.kyc.data) });
  };

  // A tab with its own read: closed with no investor, null while loading, a note when the read failed.
  const ownTab = <T,>(key: 'campaigns' | 'waterfall', read: { data: T | null; failed: string | null } | null | undefined, build: (data: T) => Record<string, unknown>) => {
    if (!investor && !args.investorChosen) return tab(key, closed);
    if (!read?.data) return tab(key, read?.failed ? { note: `The ${TAB_INFO[key].label.toLowerCase()} could not be read: ${read.failed}` } : null);
    return tab(key, build(read.data));
  };

  return {
    pipeline: tab('pipeline', !pipeline ? null : {
      asOf: pipeline.asOf,
      all: { ...pipeline.totals, tvpi: round(pipeline.totals.tvpi), dpi: round(pipeline.totals.dpi), estimatedPct: round(pipeline.totals.estimatedPct, 1) },
      strategies: pipeline.strategies.map((strategy) => strategy.label),
      investorsShown: (args.shown || pipeline.investors).length,
      rows: (args.shown || pipeline.investors).slice(0, 80).map((row) => pipelineRow(row, args.owners)),
    }),
    investments: detail('investments', (open) => ({
      // The dated flows behind the IRR are for the drill-down and Excel, not part of the tab's story.
      totals: { ...open.totals, irrFlows: undefined, dpi: round(open.totals.dpi), rvpi: round(open.totals.rvpi), tvpi: round(open.totals.tvpi), netIrrPct: round(open.totals.netIrr, 1), calledPct: round(open.totals.calledPct, 1), estimatedPct: round(open.totals.estimatedPct, 1) },
      byStrategy: open.byStrategy.map((group) => ({ strategy: group.label, investments: group.investments, commitment: group.commitment, called: group.called, distributed: group.distributed, nav: group.nav, sharePct: round(group.sharePct, 1), dpi: round(group.dpi), tvpi: round(group.tvpi) })),
      byVehicleRole: open.byRole.map((group) => ({ role: group.label, investments: group.investments, commitment: group.commitment, nav: group.nav, sharePct: round(group.sharePct, 1), tvpi: round(group.tvpi) })),
      investments: open.holdings.slice(0, 60).map((holding) => ({
        fund: holding.fundName, program: holding.programName, vehicleRole: holding.roleLabel || null, strategy: holding.strategyLabel || null, vintage: holding.vintage || null,
        committedOn: holding.commitmentDate || null, commitment: holding.commitment, called: holding.called, unfunded: holding.unfunded,
        distributed: holding.distributed, nav: holding.nav, dpi: round(holding.dpi), tvpi: round(holding.tvpi), netIrrPct: round(holding.netIrr, 1),
        noIrrBecause: holding.netIrr == null ? holding.irrNote : null,
        source: holding.source, statementDate: holding.statementDate || null, quartersNotOnFile: holding.missingPeriods.length,
      })),
    })),
    capital: detail('capital', (open) => ({
      calledToDate: open.totals.called, distributedToDate: open.totals.distributed, nav: open.totals.nav,
      quarters: open.quarters.slice(-40).map((quarter) => ({
        quarter: quarter.label, periodEnd: quarter.periodEnd, contributions: quarter.contributions, distributions: quarter.distributions, net: quarter.net,
        calledToDate: quarter.cumulativeCalled, distributedToDate: quarter.cumulativeDistributed, statementNav: quarter.statementNav,
        statements: quarter.statements, estimated: quarter.estimated,
        // The same quarter fund by fund; the page lets the user pick funds and open a quarter to see these.
        byFund: quarter.funds.map((fund) => ({ fund: fund.fundName, contributions: fund.contributions, distributions: fund.distributions, statementNav: fund.statementNav, estimated: fund.estimated })),
      })),
      byFund: [...new Set(open.holdings.map((holding) => holding.fundId))].map((fundId) => {
        const rows = open.quarters.map((quarter) => quarter.funds.find((fund) => fund.fundId === fundId)).filter((fund) => !!fund);
        const contributions = rows.reduce((sum, fund) => sum + fund!.contributions, 0);
        const distributions = rows.reduce((sum, fund) => sum + fund!.distributions, 0);
        return { fund: open.holdings.find((holding) => holding.fundId === fundId)?.fundName, contributions, distributions, net: distributions - contributions };
      }),
    })),
    lookthrough: detail('lookthrough', (open) => ({
      lookedThrough: open.lookthrough.total, holdings: open.lookthrough.positions, issuers: open.lookthrough.issuers,
      funds: open.lookthrough.funds.map((fund) => ({ fund: fund.fundName, vehicleRole: fund.roleLabel, commitment: fund.commitment, fundCommitments: fund.fundCommitments, sharePct: round(fund.sharePct), holdings: fund.positions, fundFairValue: fund.fundFairValue, investorShare: fund.amount, coveragePct: round(fund.coveragePct, 1), note: fund.note || null })),
      bySector: open.lookthrough.bySector.map((bar) => ({ sector: bar.label, amount: bar.amount, pctOfTotal: round(bar.pctOfTotal, 1) })),
      byInstrument: open.lookthrough.byInstrument.map((bar) => ({ instrument: bar.label, amount: bar.amount, pctOfTotal: round(bar.pctOfTotal, 1) })),
      largestIssuers: open.lookthrough.byIssuer.slice(0, 25).map((bar) => ({ issuer: bar.label, amount: bar.amount, pctOfTotal: round(bar.pctOfTotal, 1), holdings: bar.holdings, funds: bar.funds })),
      largestHoldings: open.lookthrough.rows.slice(0, 40).map((row) => ({ issuer: row.issuerName, holding: row.positionName, fund: row.fundName, sector: row.sector, instrument: row.instrument, fundFairValue: row.fundFairValue, sharePct: round(row.sharePct), amount: row.amount })),
      holdingsNotListed: open.lookthrough.more,
    })),
    statements: detail('statements', (open) => ({
      onFile: open.statements.length,
      latest: open.totals.lastStatementDate || null,
      notRolling: open.statements.filter((statement) => statement.rolls === false).length,
      documentsOnFile: documents == null ? null : documents.filter((document) => document.typeCode === 'CAPITAL_ACCOUNT_STATEMENT').length,
      missing: open.holdings.filter((holding) => holding.missingPeriods.length).map((holding) => ({ fund: holding.fundName, quarterEnds: holding.missingPeriods.slice(0, 12), count: holding.missingPeriods.length, noStatementAtAll: holding.source !== 'STATEMENT' })),
      statements: open.statements.slice(0, 80).map((statement) => ({
        period: statement.periodLabel, periodEnd: statement.periodEnd, fund: statement.fundName, opening: statement.opening, contributions: statement.contributions,
        distributions: statement.distributions, profitOrLoss: statement.pnl, managementFee: statement.mgmtFee, carriedInterest: statement.carry, closing: statement.closing,
        contributedToDate: statement.contributedItd, distributedToDate: statement.distributedItd, unfunded: statement.unfunded, rolls: statement.rolls,
      })),
    })),
    structure: detail('structure', (open) => ({
      profile: {
        type: open.profile.typeLabel, domicile: open.profile.domicileLabel, taxStatus: open.profile.taxStatusLabel, assets: open.profile.aum,
        privateMarketsTargetPct: open.profile.pmTargetPct, investorSince: open.profile.since, kyc: open.profile.kycStatusLabel, consultant: open.profile.consultant || null,
        commitmentPctOfAssets: round(open.profile.commitmentPctOfAum),
      },
      missingOnInvestor: open.profile.gaps,
      vehicles: open.holdings.map((holding) => ({
        program: holding.programName, vehicle: holding.fundName, vehicleRole: holding.roleLabel || null, strategy: holding.strategyLabel || null,
        commitment: holding.commitment, committedOn: holding.commitmentDate || null, vehicleCommitments: holding.fundCommitments,
        sharePct: round(holding.sharePct), ownershipPct: round(holding.ownershipPct), status: holding.statusLabel || null, pastDue: holding.pastDue, missing: holding.gaps,
      })),
    })),
    waterfall: ownTab('waterfall', args.waterfall, waterfallStory),
    campaigns: ownTab('campaigns', args.campaigns, campaignsStory),
    review: tab('review', !args.queue
      ? { note: 'The review queue needs the permission to read KYC; this user does not have it, so it is not shown.' }
      : !args.queue.data ? (args.queue.failed ? { note: `The review queue could not be read: ${args.queue.failed}` } : null)
        : queueStory(args.queue.data)),
    register: tab('register', !args.register
      ? { note: 'The KYC register needs the permission to read KYC; this user does not have it, so it is not shown.' }
      : !args.register.data ? (args.register.failed ? { note: `The KYC register could not be read: ${args.register.failed}` } : null)
        : registerStory(args.register.data)),
    kyc: kycTab('kyc', kycStory),
    alerts: kycTab('alerts', alertsStory),
    parties: kycTab('parties', partiesStory),
  };
}

const r0 = (value: number | null | undefined) => (value == null ? null : Math.round(value));

export function campaignsStory(data: InvestorCampaigns) {
  return {
    investor: data.investorName, asOf: data.asOf,
    totals: { campaigns: data.totals.campaigns, open: data.totals.open, targetOpen: r0(data.totals.target), amountOpen: r0(data.totals.amount), weightedOpen: r0(data.totals.weighted), touches: data.totals.touches },
    untaggedTouches: data.untagged.count,
    noCompanyInCrm: data.noCompany,
    campaigns: data.campaigns.slice(0, 12).map((c) => ({
      campaign: c.name, raisesFor: c.fundName, status: c.status?.label || null, done: c.done, ledBy: c.owner,
      campaignTarget: c.raiseTarget, hardCap: c.hardCap, firstClose: c.firstClose, daysToFirstClose: c.daysToFirstClose,
      stage: c.stage?.label || null, stageProbabilityPct: c.stage ? round(c.stage.probability * 100, 0) : null,
      target: c.target, amount: c.amount, weighted: r0(c.weighted), note: c.note,
      shareOfCampaignTargetPct: c.shareOfRaiseTarget == null ? null : round(c.shareOfRaiseTarget * 100, 1),
      campaignSoFar: { investors: c.campaign.investors, targeted: c.campaign.targeted, indicated: c.campaign.indicated, committed: c.campaign.committed, pctOfTarget: c.campaign.pctOfTarget == null ? null : round(c.campaign.pctOfTarget * 100, 1) },
      touches: c.touches, lastTouch: c.lastTouch ? c.lastTouch.slice(0, 10) : null, openTasks: c.openTasks,
      timeline: c.timeline.slice(0, 30).map((event) => ({ on: event.at.slice(0, 10), kind: event.kind, what: event.title, with: event.with, ourSide: event.ours, says: event.detail, by: event.by, open: event.open || undefined })),
      timelineNotListed: Math.max(0, c.timeline.length - 30),
    })),
  };
}

export function waterfallStory(data: InvestorWaterfall) {
  const t = data.totals;
  return {
    investor: data.investorName, asOf: data.asOf,
    totals: { funds: t.funds, run: t.run, contributed: r0(t.contributed), returned: r0(t.returned), capitalOutstanding: r0(t.capital), preferredOutstanding: r0(t.preferredOutstanding), distributable: r0(t.distributable), carry: r0(t.carry), toInvestor: r0(t.toInvestor), netMultiple: round(t.netMultiple, 3) },
    funds: data.funds.slice(0, 20).map((f) => ({
      fund: f.fundName, status: f.status, why: f.status === 'RUN' ? null : f.note,
      terms: f.terms ? { carryPct: f.terms.carryPercent, preferredPct: f.terms.preferredPercent, compounding: f.terms.compounding, catchUpPct: f.terms.catchUpPercent } : null,
      runOn: f.waterfallBasis,
      investor: f.investor ? {
        commitment: r0(f.investor.commitment), contributed: r0(f.investor.contributed), returned: r0(f.investor.returned), capitalOutstanding: r0(f.investor.capital), preferredOutstanding: r0(f.investor.preferredOutstanding),
        distributable: r0(f.investor.distributable), profit: r0(f.investor.profit), carry: r0(f.investor.carry), toInvestor: r0(f.investor.toInvestor), netMultiple: round(f.investor.netMultiple, 3),
        tiers: f.investor.tiers.map((tier) => ({ tier: tier.label, total: r0(tier.total), toInvestor: r0(tier.lp), toCarry: r0(tier.gp) })),
      } : null,
      interests: f.owners.map((row) => ({ class: row.className, cameInAt: row.closeLabel ? `${row.closeLabel}, ${row.closeDate}` : null, carryPercentOfProfit: row.carryPercentOfProfit, steps: row.steps.slice(-24).map((step) => ({ on: step.date, what: step.what, amount: r0(step.amount), preferredGrown: r0(step.accrued), capitalAfter: r0(step.capital), preferredOwedAfter: r0(step.preferred) })) })),
      notPaying: f.notPaying.map((row) => ({ class: row.className, why: row.why })),
      shareOfFundCarryPct: f.shareOfFundCarry == null ? null : round(f.shareOfFundCarry * 100, 1),
      wholeFund: f.fund ? { distributable: r0(f.fund.distributable), carry: r0(f.fund.earned), closes: f.fund.closes, payingInvestors: f.fund.payingOwners } : null,
      flags: f.flags,
    })),
  };
}

const lbl = (value: { label: string | null } | null | undefined) => value?.label || null;

function caseStory(record: KycCase) {
  return {
    case: record.name, type: lbl(record.type), trigger: lbl(record.trigger), status: lbl(record.status), open: record.open, dueDiligence: lbl(record.level),
    fund: record.fundName, openedOn: record.openedOn, dueOn: record.dueOn, overdue: record.overdue, decidedOn: record.decidedOn, decidedBy: record.decidedBy,
    score: record.score, proposedRating: lbl(record.proposedRating), approvedRating: lbl(record.approvedRating), overrideReason: record.overrideReason,
    approvalsNeeded: record.approvalsNeeded, conditions: record.conditions, decisionNote: record.decisionNote,
    requirementsMet: record.coverage.met, requirements: record.coverage.total, outstanding: record.coverage.outstanding, awaitingReview: record.coverage.received, expired: record.coverage.expired,
    notMet: record.requirements.filter((one) => !['VERIFIED', 'WAIVED'].includes(one.status.code || '')).slice(0, 40).map((one) => ({
      requirement: lbl(one.type) || one.name, for: one.partyName || 'the investor', status: lbl(one.status), requestedOn: one.requestedOn, receivedOn: one.receivedOn, expiresOn: one.expiresOn,
    })),
  };
}

function kycStory(kyc: InvestorKyc) {
  const s = kyc.standing;
  return {
    standing: lbl(s?.standing), because: s?.reason || null, nextReview: kyc.profile.nextReview, review: s?.reviewState || null, approvedOn: kyc.profile.approvedOn,
    rating: lbl(kyc.profile.rating),
    riskScore: kyc.risk?.score ?? null, ratingFromScore: kyc.risk?.ratingLabel || kyc.risk?.rating || null, prohibitedBy: kyc.risk?.prohibitedBy || [],
    riskFactors: (kyc.risk?.factors || []).map((factor) => ({ factor: factor.label, value: factor.valueLabel || factor.value, points: factor.points, prohibits: factor.prohibits })),
    bands: kyc.risk?.bands || null,
    legalForm: lbl(kyc.profile.legalForm), fatca: lbl(kyc.profile.fatca), crs: lbl(kyc.profile.crs), eligibility: kyc.profile.eligibility.map(lbl),
    openItems: kyc.openItems,
    cases: kyc.cases.slice(0, 20).map(caseStory),
    screenings: kyc.screenings.slice(0, 30).map((one) => ({
      subject: one.subjectName, provider: lbl(one.provider), kind: lbl(one.kind), runAt: one.runAt, outcome: lbl(one.outcome), hits: one.hitCount,
      matches: one.hits.map((hit) => ({ matchedName: hit.matchedName, list: lbl(hit.listType), source: hit.listSource, score: hit.score, disposition: lbl(hit.disposition), reason: hit.reason, decidedOn: hit.decidedOn })),
    })),
  };
}

function partyStory(party: KycParty) {
  return {
    party: party.name, kind: lbl(party.kind), naturalPerson: party.naturalPerson, country: lbl(party.country), nationalities: party.nationalities.map(lbl),
    pep: lbl(party.pep), pepPosition: party.pepPosition, bearerShares: party.bearerShares, verified: lbl(party.verified), idType: lbl(party.idType), idExpiresOn: party.idExpiresOn,
    effectivePct: round(party.effectivePct), chains: party.chains.map((chain) => ({ via: chain.via, pct: round(chain.pct) })),
    beneficialOwner: party.beneficialOwner, beneficialBecause: party.beneficialBecause,
    roles: party.roles.map((role) => ({ role: lbl(role.type), ownershipPct: role.ownershipPct, through: role.throughName, controlBasis: role.controlBasis, from: role.start, to: role.end })),
    latestScreening: party.latestScreening ? { runAt: party.latestScreening.runAt, outcome: lbl(party.latestScreening.outcome), provider: lbl(party.latestScreening.provider) } : null,
    openMatches: party.openHits,
  };
}

function partiesStory(kyc: InvestorKyc) {
  const o = kyc.ownership;
  return {
    identifiedPct: round(o.identifiedPct), layers: o.layers, beneficialOwnerThresholdPct: o.thresholdPct,
    beneficialOwners: o.beneficialOwners, beneficialOwnersVerified: o.beneficialOwnersVerified, seniorOfficialNamed: o.seniorOfficialNamed,
    gaps: o.gaps.map((gap) => ({ of: gap.ofName, missingPct: round(gap.missingPct) })),
    tree: o.tree.slice(0, 80).map((row) => ({ section: row.section, depth: row.depth, party: row.label, role: lbl(row.role), directPct: round(row.directPct), effectivePct: round(row.effectivePct), gap: row.gap })),
    parties: kyc.parties.slice(0, 60).map(partyStory),
  };
}

function alertsStory(kyc: InvestorKyc) {
  const rows = hitRows(kyc);
  return {
    open: rows.filter((row) => ['OPEN', 'ESCALATED'].includes(row.hit.disposition.code || '')).length,
    matches: rows.slice(0, 40).map(({ hit, screening }) => ({
      subject: screening.subjectName, screenedOn: screening.runAt, provider: lbl(screening.provider), list: lbl(hit.listType), source: hit.listSource,
      matchedName: hit.matchedName, otherNames: hit.listOtherNames, score: hit.score, matchedOn: hit.matchedOn, programme: hit.programme,
      listNationalities: hit.listNationalities.map(lbl), listResidence: lbl(hit.listResidence),
      approvalsNeeded: kyc.policy?.approvalsByHitList?.[hit.listType.code || ''] ?? 1,
      disposition: lbl(hit.disposition), reason: hit.reason, decidedBy: hit.decidedBy, decidedOn: hit.decidedOn,
    })),
    openAlerts: kyc.alerts.filter((alert) => alert.open).length,
    alerts: kyc.alerts.slice(0, 40).map((alert) => ({
      type: lbl(alert.type), raisedOn: alert.raisedOn, amount: alert.amount, whatWasSeen: alert.detail, status: lbl(alert.status), reason: alert.reason,
    })),
  };
}

export function registerStory(register: KycRegister) {
  return {
    asOf: register.asOf, investors: register.investors,
    byStanding: Object.fromEntries(register.standings.map((count) => [count.label, count.count])),
    byRating: Object.fromEntries(register.ratings.map((count) => [count.label, count.count])),
    rows: register.rows.slice(0, 120).map((row) => ({
      investor: row.investor, standing: row.standing.label, why: row.standingReason, rating: row.rating.label, ratingApproved: row.ratingApproved,
      approvedOn: row.approvedOn, nextReview: row.nextReview, reviewPast: row.reviewState === 'PAST',
      identifiedPct: row.identifiedPct, ownershipGaps: row.ownershipGaps,
      beneficialOwners: row.beneficialOwners, beneficialOwnersVerified: row.beneficialOwnersVerified,
      lastScreened: row.lastScreened ? row.lastScreened.slice(0, 10) : null, notScreened: row.unscreened,
      openItems: row.openItems, openMatches: row.openHits, openCases: row.openCases, unmetRequirements: row.openRequirements, openAlerts: row.openAlerts,
      fatca: row.fatca.label, crs: row.crs.label, eligibility: row.eligibility.map((one) => one.label),
    })),
    investorsNotListed: Math.max(0, register.rows.length - 120),
  };
}

function queueStory(queue: KycQueue) {
  const count = (kind: string) => queue.items.filter((item) => item.kind === kind).length;
  return {
    asOf: queue.asOf, investors: queue.investors, onHold: queue.onHold,
    counts: { matches: count('HIT'), alerts: count('AML'), cases: count('CASE'), reviewsDue: count('REFRESH'), evidenceExpiring: count('EVIDENCE') },
    items: queue.items.slice(0, 80).map((item) => ({
      kind: item.kind, what: item.detail, investor: item.investor, about: item.about, riskRating: item.ratingLabel,
      raisedOn: item.raisedOn, dueOn: item.dueOn, detail: queueLine(item) || null,
    })),
    itemsNotListed: Math.max(0, queue.items.length - 80),
  };
}

/**
 * What the Outlook pane shows for an investor (pane summary, docs/SURFACE_TABS.md), by tab, from the
 * data buildTabs publishes for the open investor. KYC tabs show only to a user who may read KYC.
 */
export const PANE: SurfacePaneSummary = {
  investments: [
    { label: 'Commitment', path: 'totals.commitment', format: 'amount' },
    { label: 'Called', path: 'totals.called', format: 'amount' },
    { label: 'Unfunded', path: 'totals.unfunded', format: 'amount' },
    { label: 'Distributed', path: 'totals.distributed', format: 'amount' },
    { label: 'NAV', path: 'totals.nav', format: 'amount' },
    { label: 'Net IRR', path: 'totals.netIrrPct', format: 'percent' },
    { label: 'TVPI', path: 'totals.tvpi', format: 'multiple' },
    { label: 'Investments', path: 'totals.investments', format: 'number' },
  ],
  campaigns: [
    { label: 'Open campaigns', path: 'totals.open', format: 'number' },
    { label: 'Target (open)', path: 'totals.targetOpen', format: 'amount' },
    { label: 'Indicated or committed', path: 'totals.amountOpen', format: 'amount' },
    { label: 'Weighted', path: 'totals.weightedOpen', format: 'amount' },
  ],
  kyc: [
    { label: 'Standing', path: 'standing' },
    { label: 'Rating', path: 'rating' },
    { label: 'Next review', path: 'nextReview', format: 'date' },
    { label: 'Risk score', path: 'riskScore', format: 'number' },
    { label: 'Open hits', path: 'openItems.hits', format: 'number' },
    { label: 'Open requirements', path: 'openItems.requirements', format: 'number' },
  ],
  waterfall: [
    { label: 'Funds run', path: 'totals.run', format: 'number' },
    { label: 'Would receive', path: 'totals.toInvestor', format: 'amount' },
    { label: 'Carry borne', path: 'totals.carry', format: 'amount' },
    { label: 'Net multiple', path: 'totals.netMultiple', format: 'multiple' },
  ],
  structure: [
    { label: 'Type', path: 'profile.type' },
    { label: 'Domicile', path: 'profile.domicile' },
    { label: 'Tax status', path: 'profile.taxStatus' },
    { label: 'Assets', path: 'profile.assets', format: 'amount' },
    { label: 'Investor since', path: 'profile.investorSince', format: 'date' },
    { label: 'Consultant', path: 'profile.consultant' },
  ],
  statements: [
    { label: 'Latest statement', path: 'latest', format: 'date' },
    { label: 'Statements on file', path: 'onFile', format: 'number' },
    { label: 'Not rolling', path: 'notRolling', format: 'number' },
  ],
};
