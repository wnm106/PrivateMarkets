/**
 * What each value on the surface points back to. A value a record holds is bound to that
 * record's attribute; a figure worked out from others says how, and lists what is behind it.
 * Every screen draws its figures through these, so a figure means the same thing wherever
 * it appears.
 */
import type { BindTarget, Derivation } from '../components/common';
import { exact, money, multiple, pct } from './format';
import type { Group, Holding, Investor, IrrFlow, LookBar, LookFund, LookRow, Pipeline, PipelineRow, Profile, Quarter, Statement, Totals } from './types';

export const PROFILE_ATTR = {
  type: ['INVESTOR_TYPE', 'Investor Type'],
  domicile: ['INVESTOR_DOMICILE', 'Domicile'],
  tax: ['INVESTOR_TAX_STATUS', 'Tax Status'],
  aum: ['INVESTOR_AUM', 'Assets Under Management'],
  pmTarget: ['INVESTOR_PM_TARGET_PCT', 'Private Markets Target'],
  since: ['INVESTOR_SINCE', 'Investor Since'],
  kyc: ['INVESTOR_KYC_STATUS', 'KYC Status'],
  consultant: ['INVESTOR_CONSULTANT', 'Consultant'],
} as const;

export const STATEMENT_ATTR = {
  opening: ['CAPACCT_OPENING', 'Opening Capital'],
  contributions: ['CAPACCT_CONTRIBUTIONS', 'Contributions'],
  distributions: ['CAPACCT_DISTRIBUTIONS', 'Distributions'],
  pnl: ['CAPACCT_PNL', 'Allocated Profit or Loss'],
  mgmtFee: ['CAPACCT_MGMT_FEE', 'Management Fee Charged'],
  carry: ['CAPACCT_CARRY', 'Carried Interest Allocation'],
  closing: ['CAPACCT_CLOSING', 'Closing Capital'],
  contributedItd: ['CAPACCT_CONTRIBUTED_ITD', 'Contributed to Date'],
  distributedItd: ['CAPACCT_DISTRIBUTED_ITD', 'Distributed to Date'],
  unfunded: ['CAPACCT_UNFUNDED', 'Unfunded Commitment'],
  ownershipPct: ['CAPACCT_OWNERSHIP_PCT', 'Ownership'],
  periodEnd: ['CAPACCT_PERIOD_END', 'Period End'],
} as const;

export function profileBind(profile: Pick<Profile, 'id' | 'name'>, key: keyof typeof PROFILE_ATTR): BindTarget {
  const [code, name] = PROFILE_ATTR[key];
  return { entityId: profile.id, entityName: profile.name, domainCode: 'INVESTOR', code, name };
}

export const fundBind = (holding: Pick<Holding, 'fundId' | 'fundName'>, code: string, name: string): BindTarget => (
  { entityId: holding.fundId, entityName: holding.fundName, domainCode: 'FUND', code, name }
);

export const commitmentBind = (holding: Pick<Holding, 'commitmentId' | 'commitmentName'>, code = 'COMMITMENT_AMOUNT', name = 'Commitment'): BindTarget => (
  { entityId: holding.commitmentId, entityName: holding.commitmentName, domainCode: 'INVESTOR_COMMITMENT', code, name }
);

export function statementBind(statement: { id: string; name: string }, key: keyof typeof STATEMENT_ATTR): BindTarget {
  const [code, name] = STATEMENT_ATTR[key];
  return { entityId: statement.id, entityName: statement.name, domainCode: 'CAPITAL_ACCOUNT', code, name };
}

export const positionBind = (row: Pick<LookRow, 'positionId' | 'positionName'>): BindTarget => (
  { entityId: row.positionId, entityName: row.positionName, domainCode: 'POSITION', code: 'MARKET_VALUE', name: 'Fair Value' }
);

/** A holding's industry: its issuer's Moody's industry, the platform's registered classification. */
export const industryBind = (row: Pick<LookRow, 'issuerId' | 'issuerName'>): BindTarget | null => (
  row.issuerId ? { entityId: row.issuerId, entityName: row.issuerName, domainCode: 'ISSUER', code: 'MOODYS_INDUSTRY_CODE', name: 'Industry' } : null
);

// ---------- one investment ----------

export type CapitalField = 'called' | 'distributed' | 'nav' | 'unfunded';

const FIELD: Record<CapitalField, { label: string; statement: keyof typeof STATEMENT_ATTR; fund: string }> = {
  called: { label: 'Called', statement: 'contributedItd', fund: 'the fund\'s funded calls' },
  distributed: { label: 'Distributed', statement: 'distributedItd', fund: 'the fund\'s paid distributions' },
  nav: { label: 'NAV', statement: 'closing', fund: 'the fund\'s NAV' },
  unfunded: { label: 'Unfunded', statement: 'unfunded', fund: '' },
};

/** The statement value a capital figure is read from, when there is a statement. */
export function capitalBind(holding: Holding, field: CapitalField): BindTarget | null {
  if (holding.source !== 'STATEMENT' || !holding.statementId) return null;
  return statementBind({ id: holding.statementId, name: `${holding.fundName} statement` }, FIELD[field].statement);
}

const shareRows = (holding: Holding): NonNullable<Derivation['rows']> => [
  { label: 'Commitment', sub: holding.fundName, value: money(holding.commitment), bind: commitmentBind(holding) },
  { label: 'Fund total commitments', sub: holding.fundName, value: money(holding.fundCommitments), bind: fundBind(holding, 'FUND_TOTAL_COMMITMENTS', 'Total Commitments') },
];

/** How an estimated figure is worked out: the commitment share of the fund. */
export function capitalHow(holding: Holding, field: CapitalField): Derivation {
  const info = FIELD[field];
  const value = money(holding[field]);
  if (holding.source === 'NONE') {
    return { title: info.label, value, formula: 'There is no capital account statement on file, and the fund has no total commitments to take a share of.' };
  }
  if (field === 'unfunded') {
    return {
      title: 'Unfunded', value,
      formula: 'Commitment less the estimated called capital. There is no capital account statement on file for this investment.',
      rows: [{ label: 'Commitment', value: money(holding.commitment), bind: commitmentBind(holding) }, { label: 'Called (estimated)', value: money(holding.called) }],
    };
  }
  const fundFigure = field === 'called' ? holding.fundCalled : field === 'distributed' ? holding.fundDistributed : holding.fundNav;
  return {
    title: `${info.label} (estimated)`, value,
    formula: `No capital account statement is on file for this investment. This is the commitment share (${pct(holding.sharePct, 2)}) of ${info.fund} at the As Of date.`,
    rows: [
      ...shareRows(holding),
      field === 'nav'
        ? { label: 'Fund NAV', value: money(fundFigure), bind: fundBind(holding, 'NAV', 'NAV') }
        : { label: field === 'called' ? 'Fund calls funded to date' : 'Fund distributions paid to date', sub: 'From the fund\'s capital activity', value: money(fundFigure) },
    ],
  };
}

export function shareHow(holding: Holding): Derivation {
  return {
    title: 'Share of the fund', value: pct(holding.sharePct, 2),
    formula: 'The investor\'s commitment over the fund\'s total commitments. Look-through takes this share of each of the fund\'s holdings.',
    rows: shareRows(holding),
  };
}

const capitalRow = (holding: Holding, field: CapitalField) => ({
  label: FIELD[field].label + (holding.source === 'ESTIMATE' ? ' (estimated)' : ''),
  sub: holding.fundName,
  value: money(holding[field]),
  bind: capitalBind(holding, field) || undefined,
});

export function ratioHow(holding: Holding, kind: 'dpi' | 'tvpi' | 'gain'): Derivation {
  if (kind === 'dpi') {
    return { title: 'DPI', value: multiple(holding.dpi), formula: 'Distributions to date over capital called to date.', rows: [capitalRow(holding, 'distributed'), capitalRow(holding, 'called')] };
  }
  if (kind === 'gain') {
    return { title: 'Gain', value: money(holding.gain), formula: 'NAV plus distributions to date, less capital called to date.', rows: [capitalRow(holding, 'nav'), capitalRow(holding, 'distributed'), capitalRow(holding, 'called')] };
  }
  return { title: 'TVPI', value: multiple(holding.tvpi), formula: 'NAV plus distributions to date, over capital called to date.', rows: [capitalRow(holding, 'nav'), capitalRow(holding, 'distributed'), capitalRow(holding, 'called')] };
}

type CashFlowLine = NonNullable<Derivation['cashFlows']>[number];

/** One flow the platform solved the IRR from, tied to the record it is read from. */
function irrLine(holding: Holding, flow: IrrFlow): CashFlowLine {
  const kind = flow.kind === 'CONTRIBUTION' ? 'Contribution' : flow.kind === 'DISTRIBUTION' ? 'Distribution' : 'NAV';
  const line = { date: flow.date, amount: flow.amount, label: `${kind}${flow.estimated ? ' (estimated)' : ''}`, sub: holding.fundName };
  if (!flow.estimated) {
    if (!flow.recordId) return line;
    const statement = { id: flow.recordId, name: `${holding.fundName} statement` };
    const key = flow.kind === 'CONTRIBUTION' ? 'contributions' : flow.kind === 'DISTRIBUTION' ? 'distributions' : 'closing';
    // A pooled rate dates every NAV on one day, which need not be this statement's period end.
    const onPeriodEnd = flow.kind !== 'NAV' || holding.statementDate === flow.date;
    return { ...line, bind: statementBind(statement, key), dateBind: onPeriodEnd ? statementBind(statement, 'periodEnd') : undefined };
  }
  // An estimated NAV is the share of the fund's NAV, worked out as the NAV column is.
  if (flow.kind === 'NAV') return { ...line, how: () => capitalHow(holding, 'nav') };
  if (!flow.recordId) return line;
  const record = flow.recordId;
  const name = `${holding.fundName} ${flow.kind === 'CONTRIBUTION' ? 'capital call' : 'distribution'}`;
  const activity = (code: string, label: string): BindTarget => ({ entityId: record, entityName: name, domainCode: 'CAPITAL_ACTIVITY', code, name: label });
  const share = (holding.sharePct ?? 0) / 100;
  return {
    ...line,
    dateBind: activity('ACTIVITY_DATE', 'Date'),
    how: () => ({
      title: `${kind} (estimated)`,
      value: money(Math.abs(flow.amount)),
      formula: `The commitment share (${pct(holding.sharePct, 2)}) of the fund's ${flow.kind === 'CONTRIBUTION' ? 'funded capital call' : 'paid distribution'} on this date.`,
      rows: [
        ...shareRows(holding),
        { label: 'Fund amount', sub: holding.fundName, value: money(share ? Math.abs(flow.amount) / share : null), bind: activity('ACTIVITY_AMOUNT', 'Amount') },
      ],
    }),
  };
}

export function irrHow(holding: Holding): Derivation {
  const basis = holding.source === 'STATEMENT'
    ? `Each statement's contributions and distributions, dated at its period end, with closing capital on ${holding.statementDate} as the value left. ${holding.statementCount} statement${holding.statementCount === 1 ? '' : 's'} on file.`
    : 'The commitment share of each of the fund\'s funded calls and paid distributions on its own date, with the share of the fund\'s NAV at the As Of date as the value left.';
  return {
    title: 'Net IRR', value: holding.netIrr == null ? '—' : pct(holding.netIrr),
    formula: holding.netIrr == null ? `No rate: ${holding.irrNote || 'the flows do not give one.'}` : `The yearly rate that discounts the investor's flows to zero (actual/365). ${basis}`,
    // A rate is shown with every cash flow it is solved from; with no rate, the figures on file.
    ...(holding.irrFlows?.length
      ? { cashFlows: holding.irrFlows.map((flow) => irrLine(holding, flow)) }
      : { rows: [capitalRow(holding, 'called'), capitalRow(holding, 'distributed'), capitalRow(holding, 'nav')] }),
  };
}

export function sourceHow(holding: Holding): Derivation {
  if (holding.source === 'STATEMENT') {
    return {
      title: 'Where the figures come from', value: 'Statement',
      formula: `The capital account statement dated ${holding.statementDate}: the latest of ${holding.statementCount} on file on or before the As Of date.${holding.missingPeriods.length ? ` Not on file: ${holding.missingPeriods.join(', ')}.` : ''}`,
      rows: (['called', 'distributed', 'nav', 'unfunded'] as CapitalField[]).map((field) => capitalRow(holding, field)),
    };
  }
  return {
    title: 'Where the figures come from', value: holding.source === 'ESTIMATE' ? 'Estimated' : 'None',
    formula: holding.source === 'ESTIMATE'
      ? 'No capital account statement is on file, so called, distributed and NAV are the commitment share of the fund\'s own figures. Add the statement to replace the estimate.'
      : 'No capital account statement is on file and the fund has no total commitments, so there is nothing to estimate from.',
    rows: holding.source === 'ESTIMATE' ? shareRows(holding) : undefined,
  };
}

// ---------- sums over investments ----------

type SumField = CapitalField | 'commitment';

function sumRows(holdings: Holding[], field: SumField): Pick<Derivation, 'rows' | 'more'> {
  const rows = holdings.slice(0, 12).map((holding) => (field === 'commitment'
    ? { label: 'Commitment', sub: holding.fundName, value: money(holding.commitment), bind: commitmentBind(holding) }
    : capitalRow(holding, field)));
  return { rows, more: Math.max(0, holdings.length - rows.length) || undefined };
}

const SUM_LABEL: Record<SumField, string> = { commitment: 'Commitment', called: 'Called', distributed: 'Distributed', nav: 'NAV', unfunded: 'Unfunded' };

export function sumHow(holdings: Holding[], field: SumField, value: number, scope: string): Derivation {
  const estimated = holdings.filter((holding) => holding.source === 'ESTIMATE').length;
  return {
    title: `${SUM_LABEL[field]}, ${scope}`, value: money(value),
    formula: `Added up over ${holdings.length} investment${holdings.length === 1 ? '' : 's'}.${field !== 'commitment' && estimated ? ` ${estimated} of them ${estimated === 1 ? 'has' : 'have'} no statement on file and ${estimated === 1 ? 'is' : 'are'} estimated.` : ''}`,
    ...sumRows(holdings, field),
  };
}

export function totalRatioHow(kind: 'dpi' | 'tvpi' | 'calledPct' | 'gain', totals: Pick<Totals | Group, 'commitment' | 'called' | 'distributed' | 'nav'>, value: string, scope: string): Derivation {
  const rows = (fields: Array<'commitment' | 'called' | 'distributed' | 'nav'>) => fields.map((field) => ({ label: SUM_LABEL[field], sub: scope, value: money(totals[field]) }));
  if (kind === 'calledPct') return { title: `Called, ${scope}`, value, formula: 'Capital called to date over commitment.', rows: rows(['called', 'commitment']) };
  if (kind === 'dpi') return { title: `DPI, ${scope}`, value, formula: 'Distributions to date over capital called to date.', rows: rows(['distributed', 'called']) };
  if (kind === 'gain') return { title: `Gain, ${scope}`, value, formula: 'NAV plus distributions to date, less capital called to date.', rows: rows(['nav', 'distributed', 'called']) };
  return { title: `TVPI, ${scope}`, value, formula: 'NAV plus distributions to date, over capital called to date.', rows: rows(['nav', 'distributed', 'called']) };
}

export function pooledIrrHow(investor: Investor): Derivation {
  const totals = investor.totals;
  const holdings = new Map(investor.holdings.map((holding) => [holding.fundId, holding]));
  const flows = totals.irrFlows ?? [];
  const valuedOn = flows.find((flow) => flow.kind === 'NAV')?.date;
  return {
    title: 'Net IRR, all investments', value: totals.netIrr == null ? '—' : pct(totals.netIrr),
    formula: totals.netIrr == null
      ? `No rate: ${totals.irrNote || 'the flows do not give one.'}`
      : `The yearly rate that discounts every contribution and distribution across the investor's funds, and the NAV left in them, to zero (actual/365). Statement flows are dated at their period end.${valuedOn ? ` Every NAV is dated ${valuedOn}.` : ''}`,
    cashFlows: flows.flatMap((flow) => {
      const holding = holdings.get(flow.fundId);
      return holding ? [irrLine(holding, flow)] : [];
    }),
    rows: investor.holdings.map((holding) => ({ label: 'Net IRR', sub: holding.fundName, value: holding.netIrr == null ? '—' : pct(holding.netIrr), how: () => irrHow(holding) })),
  };
}

export function countHow(title: string, value: string, formula: string, holdings: Holding[]): Derivation {
  return { title, value, formula, rows: holdings.slice(0, 12).map((holding) => ({ label: holding.fundName, sub: holding.roleLabel || undefined, value: money(holding.commitment), bind: commitmentBind(holding) })), more: Math.max(0, holdings.length - 12) || undefined };
}

export function pctOfAumHow(investor: Investor): Derivation {
  return {
    title: 'Commitment as a share of assets', value: pct(investor.profile.commitmentPctOfAum, 2),
    formula: 'Total commitment to these funds over the investor\'s assets under management.',
    rows: [
      { label: 'Commitment, all investments', value: money(investor.totals.commitment) },
      { label: 'Assets under management', value: money(investor.profile.aum), bind: profileBind(investor.profile, 'aum') },
    ],
  };
}

// ---------- the pipeline ----------

type PipelineField = 'commitment' | 'called' | 'distributed' | 'nav' | 'unfunded';

export function investorFigureHow(row: PipelineRow, field: PipelineField): Derivation {
  const estimated = row.totals.estimatedInvestments;
  return {
    title: `${SUM_LABEL[field]}, ${row.profile.name}`, value: money(row.totals[field]),
    formula: field === 'commitment'
      ? `Added up over the investor's ${row.totals.investments} commitment${row.totals.investments === 1 ? '' : 's'}. Open the investor to see each one.`
      : `Added up over the investor's ${row.totals.investments} investment${row.totals.investments === 1 ? '' : 's'}, each from its latest capital account statement${estimated ? `, or for ${estimated} with no statement on file, its commitment share of the fund` : ''}. Open the investor to see each one.`,
    rows: row.strategies.map((group) => ({ label: group.label, sub: `${group.investments} investment${group.investments === 1 ? '' : 's'}`, value: money(group[field]) })),
  };
}

export function investorRatioHow(row: PipelineRow): Derivation {
  return totalRatioHow('tvpi', row.totals, multiple(row.totals.tvpi), row.profile.name);
}

export function strategyChipHow(row: PipelineRow, group: Group): Derivation {
  return {
    title: `${group.label}, ${row.profile.name}`, value: money(group.commitment),
    formula: `Commitment to funds whose strategy is ${group.label}: ${pct(group.sharePct)} of the investor's commitment, over ${group.investments} investment${group.investments === 1 ? '' : 's'}.`,
    rows: [
      { label: 'Commitment', value: money(group.commitment) }, { label: 'Called', value: money(group.called) },
      { label: 'Distributed', value: money(group.distributed) }, { label: 'NAV', value: money(group.nav) },
    ],
  };
}

export function pipelineTotalHow(pipeline: Pipeline, rows: PipelineRow[], field: PipelineField, value: number): Derivation {
  return {
    title: `${SUM_LABEL[field]}, ${rows.length === pipeline.investors.length ? 'all investors' : 'investors shown'}`, value: money(value),
    formula: `Added up over ${rows.length} investor${rows.length === 1 ? '' : 's'}.`,
    rows: rows.slice(0, 12).map((row) => ({ label: row.profile.name, value: money(row.totals[field]) })),
    more: Math.max(0, rows.length - 12) || undefined,
  };
}

export function cellHow(title: string, rows: PipelineRow[], strategyCode: string | null): Derivation {
  const amount = (row: PipelineRow) => (strategyCode ? row.strategies.find((group) => group.code === strategyCode)?.commitment ?? 0 : row.totals.commitment);
  return {
    title, value: money(rows.reduce((sum, row) => sum + amount(row), 0)),
    formula: `${rows.length} investor${rows.length === 1 ? '' : 's'}, and their commitment${strategyCode ? ' to funds of this strategy' : ''}.`,
    rows: rows.slice(0, 12).map((row) => ({ label: row.profile.name, value: money(amount(row)) })),
    more: Math.max(0, rows.length - 12) || undefined,
  };
}

// ---------- capital by quarter ----------

export function quarterHow(quarter: Quarter, field: 'contributions' | 'distributions' | 'net' | 'cumulativeCalled' | 'cumulativeDistributed' | 'statementNav', statements: Statement[]): Derivation {
  const inQuarter = statements.filter((statement) => statement.periodEnd === quarter.periodEnd);
  const names: Record<typeof field, string> = {
    contributions: 'Contributions', distributions: 'Distributions', net: 'Net cash to the investor',
    cumulativeCalled: 'Called to date', cumulativeDistributed: 'Distributed to date', statementNav: 'NAV on statements',
  };
  const formula: Record<typeof field, string> = {
    contributions: 'Contributions on the statements dated this quarter end, across funds.',
    distributions: 'Distributions on the statements dated this quarter end, across funds.',
    net: 'Distributions less contributions in the quarter. Negative is cash paid in.',
    cumulativeCalled: 'Contributions in this quarter and every quarter before it.',
    cumulativeDistributed: 'Distributions in this quarter and every quarter before it.',
    statementNav: `Closing capital on the ${quarter.statements} statement${quarter.statements === 1 ? '' : 's'} dated this quarter end. A fund with no statement for the quarter is not in it.`,
  };
  const key = field === 'contributions' ? 'contributions' : field === 'distributions' ? 'distributions' : field === 'statementNav' ? 'closing' : null;
  const value = field === 'statementNav' ? money(quarter.statementNav) : money(quarter[field]);
  return {
    title: `${names[field]}, ${quarter.label}`, value,
    formula: formula[field] + (quarter.estimated && field !== 'statementNav' ? ' Part of it is the commitment share of a fund\'s own calls and distributions, where no statement is on file.' : ''),
    rows: key ? inQuarter.map((statement) => ({ label: statement.fundName, sub: statement.periodLabel, value: exact(statement[key]), bind: statementBind(statement, key) })) : undefined,
  };
}

// ---------- statements ----------

export function rollHow(statement: Statement): Derivation {
  const line = (label: string, key: 'opening' | 'contributions' | 'distributions' | 'pnl' | 'carry' | 'closing') => ({ label, value: exact(statement[key]), bind: statementBind(statement, key) });
  return {
    title: 'Roll forward', value: statement.rolls == null ? 'Not checked' : statement.rolls ? 'Rolls' : `Off by ${exact(statement.difference)}`,
    formula: 'Opening capital plus contributions, less distributions, plus allocated profit or loss, carried interest and other movements should equal closing capital.',
    rows: [line('Opening', 'opening'), line('Contributions', 'contributions'), line('Distributions', 'distributions'), line('Profit or loss', 'pnl'), line('Carried interest', 'carry'), line('Closing', 'closing')],
  };
}

// ---------- look-through ----------

export function lookRowHow(row: LookRow): Derivation {
  return {
    title: `Look-through, ${row.issuerName}`, value: money(row.amount),
    formula: `The investor's share of ${row.fundName} (${pct(row.sharePct, 2)}: its commitment over the fund's total commitments) times the fund's fair value in this holding.`,
    rows: [{ label: 'Fund fair value', sub: row.positionName, value: money(row.fundFairValue), bind: positionBind(row) }, { label: 'Share of the fund', value: pct(row.sharePct, 2) }],
  };
}

export function lookBarHow(bar: LookBar, rows: LookRow[], by: 'issuer' | 'sector' | 'instrument', value: string, more: number): Derivation {
  const members = rows.filter((row) => (by === 'issuer' ? (row.issuerId || row.issuerName) === bar.key : by === 'sector' ? row.sector === bar.key : row.instrument === bar.key));
  return {
    title: `Look-through, ${bar.label}`, value,
    formula: `The investor's share of ${bar.holdings} holding${bar.holdings === 1 ? '' : 's'} in ${bar.funds} fund${bar.funds === 1 ? '' : 's'}: ${pct(bar.pctOfTotal)} of everything looked through.${more ? ' The list below covers only the largest holdings.' : ''}`,
    rows: members.slice(0, 12).map((row) => ({ label: row.positionName, sub: `${row.fundName} · ${pct(row.sharePct, 2)} of ${money(row.fundFairValue)}`, value: money(row.amount) })),
    more: Math.max(0, bar.holdings - Math.min(12, members.length)) || undefined,
  };
}

export function lookFundHow(fund: LookFund, field: 'amount' | 'fundFairValue' | 'coverage', rows: LookRow[]): Derivation {
  const members = rows.filter((row) => row.fundId === fund.fundId);
  if (field === 'coverage') {
    return {
      title: `Holdings on file, ${fund.fundName}`, value: pct(fund.coveragePct),
      formula: 'The fair value of the fund\'s holdings on file over the fund\'s NAV. Well under 100% means the schedule of investments on file is incomplete, so look-through shows only part of the fund.',
      rows: [
        { label: 'Fair value of holdings on file', value: money(fund.fundFairValue) },
        { label: 'Fund NAV', value: money(fund.fundNav), bind: { entityId: fund.fundId, entityName: fund.fundName, domainCode: 'FUND', code: 'NAV', name: 'NAV' } },
      ],
    };
  }
  return {
    title: field === 'amount' ? `Investor's share of holdings, ${fund.fundName}` : `Fair value of holdings, ${fund.fundName}`,
    value: money(field === 'amount' ? fund.amount : fund.fundFairValue),
    formula: field === 'amount'
      ? `The investor's share of the fund (${pct(fund.sharePct, 2)}) times the fair value of each of its ${fund.positions} holdings on file.`
      : `Fair value of the fund's ${fund.positions} holdings on file at the As Of date. Hypothetical positions are left out.`,
    rows: members.slice(0, 12).map((row) => ({ label: row.positionName, value: money(field === 'amount' ? row.amount : row.fundFairValue), bind: field === 'amount' ? undefined : positionBind(row) })),
    more: Math.max(0, fund.positions - Math.min(12, members.length)) || undefined,
  };
}

export function lookTotalHow(investor: Investor): Derivation {
  const look = investor.lookthrough;
  return {
    title: 'Looked through', value: money(look.total),
    formula: `The investor's share of ${look.positions} holdings of ${look.issuers} issuers, across the funds it has a share of.`,
    rows: look.funds.map((fund) => ({ label: fund.fundName, sub: fund.sharePct == null ? 'No share' : `${pct(fund.sharePct, 2)} of ${money(fund.fundFairValue)}`, value: money(fund.amount) })),
  };
}
