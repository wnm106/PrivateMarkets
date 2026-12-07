/**
 * What each displayed value points back to: one attribute on one record. Right-click on a bound
 * value opens that record's sources for that attribute.
 */
import type { BindTarget } from '../components/common';
import { ATTR, type Fund, type Instrument, type Quarter, type QuarterField } from './data';

const QUARTER_NAMES: Record<QuarterField, string> = {
  periodEnd: 'Quarter end', filed: 'Filed', form: 'Form',
  interestIncome: 'Interest income', pikIncome: 'PIK income', dividendIncome: 'Dividend income', feeIncome: 'Fee income',
  interestExpense: 'Interest expense', baseFee: 'Base management fee', incentiveFee: 'Income incentive fee', feeWaiver: 'Fees waived',
  adminExpense: 'Administration expense', otherExpense: 'Other expenses', taxExpense: 'Income and excise taxes',
  realizedGain: 'Net realized gain (loss)', unrealizedChange: 'Net change in unrealized appreciation', cgIncentiveFee: 'Capital gains incentive fee accrual',
  totalAssets: 'Total assets', investmentsFv: 'Investments at fair value', investmentsCost: 'Investments at cost', cash: 'Cash and equivalents',
  netAssets: 'Net assets', debt: 'Debt outstanding', sbaDebt: 'SBA debentures outstanding', preferred: 'Preferred stock',
  sharesOutstanding: 'Shares outstanding', weightedShares: 'Weighted average shares', sharePrice: 'Share price',
  sharesIssued: 'Shares issued', issueProceeds: 'Issuance proceeds', sharesRepurchased: 'Shares repurchased', repurchaseCost: 'Repurchase cost',
  divBasePs: 'Base dividend per share', divSupplementalPs: 'Supplemental dividend per share', divSpecialPs: 'Special dividend per share',
  portfolioCompanies: 'Portfolio companies', debtYieldCostPct: 'Yield on debt investments at cost', firstLienPct: 'First lien share',
  floatingRatePct: 'Floating rate share', nonAccrualCost: 'Non-accruals at cost', nonAccrualFv: 'Non-accruals at fair value',
  newCommitments: 'New commitments', fundings: 'Fundings', repayments: 'Sales and repayments',
  taxableIncome: 'Estimated taxable income', capGainNetIncome: 'Net capital gain income', spillover: 'Undistributed taxable income',
  charOrdinaryPct: 'Distributions: ordinary income', charQualifiedPct: 'Distributions: qualified dividends', charCapGainPct: 'Distributions: capital gain',
  charRocPct: 'Distributions: return of capital',
  qualifyingAssetsPct: 'Qualifying assets', ricGoodIncomePct: 'RIC qualifying income', ricDiversifiedPct: 'RIC 50% basket', ricLargestIssuerPct: 'RIC largest issuer',
};

export const quarterName = (field: QuarterField) => QUARTER_NAMES[field];

/** One filed figure of one quarter. */
export const onQuarter = (q: Pick<Quarter, 'id' | 'name' | 'label'>, field: QuarterField): BindTarget => ({
  entityId: q.id, entityName: q.name, domainCode: 'BDC_QUARTER', code: ATTR.quarter[field], name: `${QUARTER_NAMES[field]}, ${q.label}`,
});

export const onFund = (f: Pick<Fund, 'id' | 'name'>, field: keyof typeof ATTR.fund, name: string): BindTarget => ({
  entityId: f.id, entityName: f.name, domainCode: 'FUND', code: ATTR.fund[field], name,
});

export type InstrumentField = 'type' | 'holder' | 'commitment' | 'outstanding' | 'borrowingBase' | 'benchmark' | 'spreadBps' | 'maturity'
  | 'secured' | 'inAssetCoverage' | 'rateType' | 'couponPct' | 'issued' | 'rating';

/** One term of an instrument, on whichever record type holds it. Null when that record type has no such field. */
export function onInstrument(i: Pick<Instrument, 'id' | 'name' | 'domain'>, field: InstrumentField, name: string): BindTarget | null {
  const map = (i.domain === 'CREDIT_FACILITY' ? ATTR.facility : ATTR.financing) as Record<string, string>;
  const code = map[field];
  return code ? { entityId: i.id, entityName: i.name, domainCode: i.domain, code, name: `${name}, ${i.name}` } : null;
}

/** Record pages in the app. */
export const recordPath = {
  // A BDC's fund page opens on this surface; view=fund opens the fund page itself.
  fund: (id: string) => `/funds/${id}/overview?view=fund`,
  instrument: (i: Pick<Instrument, 'id' | 'domain'>) => (i.domain === 'CREDIT_FACILITY' ? `/credit-facilities/${i.id}` : `/bdc_financings/${i.id}`),
  quarter: (id: string) => `/bdc_quarters/${id}`,
  position: (id: string) => `/positions/${id}`,
};
