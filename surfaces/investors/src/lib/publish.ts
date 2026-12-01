/**
 * What every view and tab tells the assistant, open or not (docs/SURFACE_TABS.md). The data is
 * built from the same records the screens draw, with the user's dates already applied, and
 * carries no ids that only the screen uses. Amounts are dollars.
 */
import type { SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { DocumentRow, Investor, Pipeline, PipelineRow, TabKey } from './types';

export type PublishKey = 'pipeline' | TabKey;

export const TAB_INFO: Record<PublishKey, { label: string; purpose: string; howToRead: string }> = {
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
    howToRead: 'Amounts are US dollars. net is distributions less contributions: negative is cash paid in. statementNav adds only the funds with a statement dated that quarter end, so it is not the investor\'s whole NAV when a statement is missing. estimated means part of the quarter is a commitment share of a fund\'s own activity.',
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
}): Record<PublishKey, SurfaceTabPayload> {
  const { pipeline, investor, documents } = args;
  const tab = (key: PublishKey, data: Record<string, unknown> | null): SurfaceTabPayload => ({ ...TAB_INFO[key], data });
  // With no investor open the investor tabs have nothing to show: say that, rather than read as still loading.
  const closed = { note: 'No investor is open. Open one from the investor pipeline to see this tab.' };
  const detail = (key: TabKey, build: (open: Investor) => Record<string, unknown>) => tab(key, investor ? { investor: investor.profile.name, asOf: investor.asOf, ...build(investor) } : args.investorChosen ? null : closed);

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
      })),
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
  };
}
