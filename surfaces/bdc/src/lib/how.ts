/**
 * How each figure with no attribute of its own is worked out, in words, with the filed figures
 * behind it. Shown when a person right-clicks it. Every number came back from bdcBook; nothing is
 * recomputed here, only listed.
 */
import type { Derivation } from '../components/common';
import type { Bar, Book, CapitalStructure, Fund, Instrument, Liquidity, Portfolio, Position, Quarter, QuarterField, RegulatoryTest, ReturnPeriod, TaxYear } from './data';
import { POSITION_ATTR } from './data';
import { onFund, onInstrument, onQuarter, quarterName } from './binds';
import { basisWords, fmtPct, fmtPs, fmtShares, fmtUsd, fmtX } from './format';

const money = new Set<QuarterField>([
  'interestIncome', 'pikIncome', 'dividendIncome', 'feeIncome', 'interestExpense', 'baseFee', 'incentiveFee', 'feeWaiver', 'adminExpense',
  'otherExpense', 'taxExpense', 'realizedGain', 'unrealizedChange', 'cgIncentiveFee', 'totalAssets', 'investmentsFv', 'investmentsCost', 'cash',
  'netAssets', 'debt', 'sbaDebt', 'preferred', 'issueProceeds', 'repurchaseCost', 'nonAccrualCost', 'nonAccrualFv', 'newCommitments', 'fundings',
  'repayments', 'taxableIncome', 'capGainNetIncome', 'spillover',
]);
const perShare = new Set<QuarterField>(['divBasePs', 'divSupplementalPs', 'divSpecialPs', 'sharePrice']);
const shares = new Set<QuarterField>(['sharesOutstanding', 'weightedShares', 'sharesIssued', 'sharesRepurchased']);

/** A filed figure as shown, in its own unit. */
export function fmtField(q: Quarter, field: QuarterField): string {
  const v = q[field] as number | string | null;
  if (v == null) return '—';
  if (typeof v === 'string') return v;
  if (money.has(field)) return fmtUsd(v);
  if (perShare.has(field)) return fmtPs(v);
  if (shares.has(field)) return fmtShares(v);
  if (field === 'portfolioCompanies') return String(v);
  return fmtPct(v);
}

/** A row per filed figure, each opening its own sources. */
export const rows = (q: Quarter, fields: QuarterField[], sign: Partial<Record<QuarterField, string>> = {}) =>
  fields.map((field) => ({ label: `${sign[field] ?? ''}${quarterName(field)}`, sub: q.label, value: fmtField(q, field), bind: onQuarter(q, field) }));

const prior = (book: Book, q: Quarter) => { const i = book.quarters.indexOf(q); return i > 0 ? book.quarters[i - 1] : null; };

export function tiiHow(q: Quarter): Derivation {
  return { title: `Total investment income, ${q.label}`, value: fmtUsd(q.tii), formula: 'Interest, PIK, dividend and fee income earned in the quarter, added up.', rows: rows(q, ['interestIncome', 'pikIncome', 'dividendIncome', 'feeIncome']) };
}

export function preFeeHow(q: Quarter): Derivation {
  return {
    title: `NII before adviser fees, ${q.label}`, value: fmtUsd(q.preFeeNii),
    formula: 'Total investment income less interest expense, administration, other expenses and taxes: what the portfolio earned before the base management and incentive fees.',
    rows: [{ label: 'Total investment income', sub: q.label, value: fmtUsd(q.tii) }, ...rows(q, ['interestExpense', 'adminExpense', 'otherExpense', 'taxExpense'], { interestExpense: 'less ', adminExpense: 'less ', otherExpense: 'less ', taxExpense: 'less ' })],
  };
}

export function preIncentiveHow(q: Quarter): Derivation {
  return {
    title: `Pre-incentive fee NII, ${q.label}`, value: fmtUsd(q.preIncentiveNii),
    formula: 'NII before adviser fees less the base management fee. The income incentive fee hurdle is tested on this figure.',
    rows: [{ label: 'NII before adviser fees', sub: q.label, value: fmtUsd(q.preFeeNii) }, ...rows(q, ['baseFee'], { baseFee: 'less ' })],
  };
}

export function niiHow(q: Quarter): Derivation {
  return {
    title: `Net investment income, ${q.label}`, value: fmtUsd(q.nii),
    formula: 'Pre-incentive fee NII less the income incentive fee, plus any fees the adviser waived.',
    rows: [{ label: 'Pre-incentive fee NII', sub: q.label, value: fmtUsd(q.preIncentiveNii) }, ...rows(q, ['incentiveFee', 'feeWaiver'], { incentiveFee: 'less ', feeWaiver: 'plus ' })],
  };
}

export function netIncreaseHow(q: Quarter): Derivation {
  return {
    title: `Net increase in net assets from operations, ${q.label}`, value: fmtUsd(q.netIncrease),
    formula: 'NII plus net realized gains and the change in unrealized appreciation, less the capital gains incentive fee accrual. The street calls it earnings, or EPS per share.',
    rows: [{ label: 'Net investment income', sub: q.label, value: fmtUsd(q.nii) }, ...rows(q, ['realizedGain', 'unrealizedChange', 'cgIncentiveFee'], { cgIncentiveFee: 'less ' })],
  };
}

export function expensesHow(q: Quarter): Derivation {
  return {
    title: `Expenses, ${q.label}`, value: fmtUsd(q.netExpenses),
    formula: 'Every expense of the quarter added up, less the fees the adviser waived.',
    rows: rows(q, ['interestExpense', 'baseFee', 'incentiveFee', 'adminExpense', 'otherExpense', 'taxExpense', 'feeWaiver'], { feeWaiver: 'less ' }),
  };
}

/** A per-share figure: an amount over weighted average shares (NAV per share uses shares at quarter end). */
export function perShareHow(q: Quarter, title: string, amount: number, value: number | null, amountLabel: string): Derivation {
  return {
    title: `${title}, ${q.label}`, value: fmtPs(value, 3),
    formula: `${amountLabel} over the quarter's weighted average shares outstanding.`,
    rows: [{ label: amountLabel, sub: q.label, value: fmtUsd(amount) }, ...rows(q, ['weightedShares'])],
  };
}

export function navPsHow(q: Quarter): Derivation {
  return { title: `NAV per share, ${q.label}`, value: fmtPs(q.perShare.nav), formula: 'Net assets at quarter end over shares outstanding at quarter end.', rows: rows(q, ['netAssets', 'sharesOutstanding']) };
}

export function dividendTotalHow(q: Quarter): Derivation {
  return { title: `Dividends declared per share, ${q.label}`, value: fmtPs(q.perShare.dividendTotal), formula: 'Base, supplemental and special dividends declared for the quarter, added up.', rows: rows(q, ['divBasePs', 'divSupplementalPs', 'divSpecialPs']) };
}

export function coverageHow(q: Quarter, which: 'base' | 'total'): Derivation {
  const dividend = which === 'base' ? q.perShare.dividendBase : q.perShare.dividendTotal;
  return {
    title: `Dividend coverage (${which === 'base' ? 'base dividend' : 'all dividends'}), ${q.label}`, value: fmtPct(q.coverage[which], 0),
    formula: `NII per share over the ${which === 'base' ? 'base' : 'total'} dividend declared per share. Under 100% the BDC paid more than it earned and drew on spillover income or NAV.`,
    rows: [
      { label: 'NII per share', sub: `${fmtUsd(q.nii)} over ${fmtShares(q.weightedShares)} weighted shares`, value: fmtPs(q.perShare.nii, 3) },
      ...(which === 'base' ? rows(q, ['divBasePs']) : [{ label: 'Dividends declared per share', sub: q.label, value: fmtPs(dividend) }]),
    ],
  };
}

type YieldKey = keyof Quarter['yields'];
const YIELD_TEXT: Partial<Record<YieldKey, [string, string, (q: Quarter) => number | null]>> = {
  incomeOnInvestments: ['Income yield on investments', 'Total investment income times four, over the average of opening and closing investments at fair value.', (q) => q.tii],
  preFeeNiiOnNav: ['NII yield before adviser fees', 'NII before the base and incentive fees, times four, over average net assets.', (q) => q.preFeeNii],
  preIncentiveNiiOnNav: ['NII yield after the base fee', 'Pre-incentive fee NII, times four, over average net assets.', (q) => q.preIncentiveNii],
  niiOnNav: ['NII return on equity', 'NII after both fees and waivers, times four, over average net assets.', (q) => q.nii],
  netIncreaseOnNav: ['Total return on equity', 'Net increase in net assets from operations, times four, over average net assets.', (q) => q.netIncrease],
  baseFeeDrag: ['Base fee drag', 'The base management fee, times four, over average net assets: what the base fee costs shareholders a year.', (q) => q.baseFee],
  incentiveFeeDrag: ['Incentive fee drag', 'The income incentive fee, times four, over average net assets.', (q) => q.incentiveFee],
  costOfDebt: ['Cost of debt', 'Interest expense, times four, over the average of opening and closing debt outstanding.', (q) => q.interestExpense],
};

export function yieldHow(book: Book, q: Quarter, key: YieldKey): Derivation {
  const p = prior(book, q);
  if (key === 'dividendOnNav' || key === 'dividendOnPrice') {
    const price = key === 'dividendOnPrice';
    return {
      title: `Dividend yield on ${price ? 'price' : 'NAV'}, ${q.label}`, value: fmtPct(q.yields[key]),
      formula: `The base dividend per share times four, over ${price ? 'the closing share price' : 'NAV per share'} at quarter end.`,
      rows: [...rows(q, ['divBasePs']), price ? rows(q, ['sharePrice'])[0] : { label: 'NAV per share', sub: q.label, value: fmtPs(q.perShare.nav) }],
    };
  }
  if (key === 'debtYieldCost') return { title: `Yield on debt investments at cost, ${q.label}`, value: fmtPct(q.yields.debtYieldCost, 2), formula: 'As the BDC reports it.', rows: rows(q, ['debtYieldCostPct']) };
  const [title, formula, amount] = YIELD_TEXT[key]!;
  const denominator: QuarterField = key === 'incomeOnInvestments' ? 'investmentsFv' : key === 'costOfDebt' ? 'debt' : 'netAssets';
  return {
    title: `${title}, ${q.label}`, value: fmtPct(q.yields[key]), formula,
    rows: [
      { label: 'For the quarter', sub: q.label, value: fmtUsd(amount(q)) },
      ...(p ? rows(p, [denominator]).map((r) => ({ ...r, label: `Opening: ${r.label}` })) : []),
      ...rows(q, [denominator]).map((r) => ({ ...r, label: `Closing: ${r.label}` })),
    ],
  };
}

export function leverageHow(q: Quarter, which: 'debtToEquity' | 'netDebtToEquity' | 'assetCoverage' | 'assetCoverageWithPreferred'): Derivation {
  const v = q.leverage[which];
  const formula = {
    debtToEquity: 'Debt outstanding at quarter end, SBA debentures included, over net assets.',
    netDebtToEquity: 'Debt outstanding less cash, over net assets.',
    assetCoverage: 'Net assets plus debt (SBA debentures left out) and preferred stock, over debt with SBA debentures left out: total assets less liabilities that are not senior securities, over senior securities representing debt. The 1940 Act asks at least the fund\'s minimum after any borrowing.',
    assetCoverageWithPreferred: 'The same total over debt (SBA debentures left out) and preferred stock together: the coverage of every senior security.',
  }[which];
  return {
    title: `${{ debtToEquity: 'Debt to equity', netDebtToEquity: 'Net debt to equity', assetCoverage: 'Asset coverage', assetCoverageWithPreferred: 'Asset coverage with preferred' }[which]}, ${q.label}`,
    value: which.startsWith('asset') ? fmtPct(v, 0) : fmtX(v), formula,
    rows: rows(q, which.startsWith('asset') ? ['netAssets', 'debt', 'sbaDebt', 'preferred'] : which === 'netDebtToEquity' ? ['debt', 'cash', 'netAssets'] : ['debt', 'netAssets']),
  };
}

export function priceToNavHow(q: Quarter): Derivation {
  return { title: `Price to NAV, ${q.label}`, value: fmtX(q.priceToNav), formula: 'Closing share price over NAV per share at quarter end. Above 1.0x the BDC can issue shares without diluting NAV.', rows: [...rows(q, ['sharePrice']), { label: 'NAV per share', sub: q.label, value: fmtPs(q.perShare.nav) }] };
}

export function nonAccrualHow(q: Quarter, at: 'cost' | 'fv'): Derivation {
  return {
    title: `Non-accruals at ${at === 'cost' ? 'cost' : 'fair value'}, ${q.label}`, value: fmtPct(at === 'cost' ? q.nonAccrual.costPct : q.nonAccrual.fvPct),
    formula: `Investments on non-accrual over the whole portfolio, both at ${at === 'cost' ? 'amortized cost' : 'fair value'}.`,
    rows: rows(q, at === 'cost' ? ['nonAccrualCost', 'investmentsCost'] : ['nonAccrualFv', 'investmentsFv']),
  };
}

export function deploymentHow(q: Quarter): Derivation {
  return { title: `Net deployment, ${q.label}`, value: fmtUsd(q.netDeployment), formula: 'Investments funded less sales and repayments in the quarter. Positive means the portfolio grew.', rows: rows(q, ['fundings', 'repayments']) };
}

export function bridgeHow(q: Quarter, key: string): Derivation {
  const step = q.navBridge.find((s) => s.key === key);
  const value = fmtPs(step?.perShare, 3);
  switch (key) {
    case 'start': return { title: `NAV per share at the start of ${q.label}`, value, formula: 'NAV per share at the end of the quarter before.' };
    case 'nii': return perShareHow(q, 'NII per share', q.nii, q.perShare.nii, 'Net investment income');
    case 'dividends': return dividendTotalHow(q);
    case 'gains': return { title: `Net gains per share, ${q.label}`, value, formula: 'Net realized gains and the change in unrealized appreciation, less the capital gains incentive fee accrual, over weighted average shares.', rows: rows(q, ['realizedGain', 'unrealizedChange', 'cgIncentiveFee', 'weightedShares']) };
    case 'shares': return { title: `Share issuance, buybacks and other, ${q.label}`, value, formula: 'What the other steps leave of the change in NAV per share: shares issued above NAV add to it and below NAV take from it, buybacks below NAV add to it, and per-share rounding between weighted and closing shares falls here.', rows: rows(q, ['sharesIssued', 'issueProceeds', 'sharesRepurchased', 'repurchaseCost']) };
    default: return navPsHow(q);
  }
}

export function feeCheckHow(fund: Fund, q: Quarter, which: 'base' | 'incentive'): Derivation {
  const t = fund.terms;
  if (which === 'base') {
    const c = q.feeChecks.base;
    return {
      title: `Base management fee from the terms, ${q.label}`, value: fmtUsd(c.expected),
      formula: `${fmtPct(t.baseFeePct, 2)} a year, over four, on ${basisWords(t.baseFeeBasis)} at the quarter's opening and closing balance sheets (${fmtUsd(c.basis)}). The reported fee should match within 2%.`,
      rows: [
        { label: 'Base fee rate', value: fmtPct(t.baseFeePct, 2), bind: onFund(fund, 'baseFeePct', 'Base management fee') },
        { label: 'Fee basis', value: basisWords(t.baseFeeBasis), bind: onFund(fund, 'baseFeeBasis', 'Base fee basis') },
        ...rows(q, ['totalAssets', 'cash', 'baseFee']),
      ],
    };
  }
  const c = q.feeChecks.incentive;
  return {
    title: `Income incentive fee from the terms, ${q.label}`, value: fmtUsd(c.expected),
    formula: `Pre-incentive fee NII returned ${fmtPct(c.returnPct, 2)} on net assets at the start of the quarter. Nothing is due up to the ${fmtPct(c.hurdlePct, 2)} hurdle; all of the excess goes to the adviser until the return reaches ${fmtPct(c.catchUpPct, 3)} (the catch-up); above that the adviser takes ${fmtPct(t.incentiveIncomePct, 1)} of all of it.`,
    rows: [
      { label: 'Pre-incentive fee NII', sub: q.label, value: fmtUsd(q.preIncentiveNii) },
      { label: 'Net assets at the start of the quarter', value: fmtUsd(c.basis) },
      { label: 'Hurdle, per quarter', value: fmtPct(t.hurdleQtrPct, 2), bind: onFund(fund, 'hurdleQtrPct', 'Incentive fee hurdle (quarterly)') },
      { label: 'Incentive fee rate', value: fmtPct(t.incentiveIncomePct, 1), bind: onFund(fund, 'incentiveIncomePct', 'Income incentive fee rate') },
      ...rows(q, ['incentiveFee']),
    ],
  };
}

export function catchUpHow(fund: Fund): Derivation {
  return {
    title: 'Catch-up ends at', value: fmtPct(fund.terms.catchUpQtrPct, 3),
    formula: 'The hurdle over one less the incentive fee rate. Up to here the adviser takes all of the return above the hurdle; past it, the adviser has its full share of everything.',
    rows: [
      { label: 'Hurdle, per quarter', value: fmtPct(fund.terms.hurdleQtrPct, 2), bind: onFund(fund, 'hurdleQtrPct', 'Incentive fee hurdle (quarterly)') },
      { label: 'Incentive fee rate', value: fmtPct(fund.terms.incentiveIncomePct, 1), bind: onFund(fund, 'incentiveIncomePct', 'Income incentive fee rate') },
    ],
  };
}

export function feeLoadHow(q: Quarter): Derivation {
  return { title: `Adviser fees as a share of income, ${q.label}`, value: fmtPct(q.feeLoadPct), formula: 'Base and incentive fees less waivers, over total investment income.', rows: [...rows(q, ['baseFee', 'incentiveFee', 'feeWaiver']), { label: 'Total investment income', sub: q.label, value: fmtUsd(q.tii) }] };
}

export function distributionsHow(q: Quarter): Derivation {
  return { title: `Dividends declared, ${q.label}`, value: fmtUsd(q.distributions), formula: 'Dividends declared per share for the quarter times shares outstanding at quarter end.', rows: [...rows(q, ['divBasePs', 'divSupplementalPs', 'divSpecialPs', 'sharesOutstanding'])] };
}

// ---------- capital structure ----------

function instrumentRows(list: Instrument[]): NonNullable<Derivation['rows']> {
  return list.map((i) => ({ label: i.name, sub: i.typeLabel, value: fmtUsd(i.outstanding), bind: onInstrument(i, 'outstanding', i.domain === 'CREDIT_FACILITY' ? 'Drawn' : 'Outstanding') }));
}

export function capitalHow(c: CapitalStructure, which: string, latest: Quarter | null): Derivation {
  const debtList = c.instruments.filter((i) => !i.preferred);
  const naRow = latest ? rows(latest, ['netAssets']) : [];
  switch (which) {
    case 'debt': return { title: 'Debt outstanding', value: fmtUsd(c.debt), formula: 'Every borrowing outstanding at the As Of date: facilities drawn, notes, securitizations and SBA debentures.', rows: instrumentRows(debtList) };
    case 'preferred': return { title: 'Preferred stock', value: fmtUsd(c.preferred), formula: 'Liquidation preference of preferred stock outstanding.', rows: instrumentRows(c.instruments.filter((i) => i.preferred)) };
    case 'secured': return { title: 'Secured debt', value: fmtUsd(c.secured), formula: 'Facilities and securitizations secured by the BDC\'s assets.', rows: instrumentRows(debtList.filter((i) => i.layer === 'SECURED')) };
    case 'unsecuredPct': return { title: 'Unsecured share of debt', value: fmtPct(c.unsecuredPct, 0), formula: 'Unsecured notes and SBA debentures over all debt. Rating agencies look for a large unsecured share.', rows: instrumentRows(debtList.filter((i) => i.layer !== 'SECURED')) };
    case 'fixedPct': return { title: 'Fixed-rate share of debt', value: fmtPct(c.fixedPct, 0), formula: 'Fixed-rate debt over all debt. A floating-rate portfolio funded with fixed-rate debt earns less when rates fall.', rows: instrumentRows(debtList.filter((i) => !i.floating)) };
    case 'undrawn': return { title: 'Undrawn commitments', value: fmtUsd(c.undrawn), formula: 'Commitment less drawn, on each credit facility.', rows: c.instruments.filter((i) => i.undrawn != null).map((i) => ({ label: i.name, sub: `${fmtUsd(i.outstanding)} drawn of ${fmtUsd(i.commitment)}`, value: fmtUsd(i.undrawn), bind: onInstrument(i, 'commitment', 'Facility commitment') })) };
    case 'liquidity': return { title: 'Liquidity', value: fmtUsd(c.liquidity), formula: 'Cash at the latest quarter end plus undrawn commitments on the credit facilities.', rows: [...(latest ? rows(latest, ['cash']) : []), { label: 'Undrawn commitments', value: fmtUsd(c.undrawn) }] };
    case 'debtToEquity': return { title: 'Debt to equity', value: fmtX(c.debtToEquity), formula: `Debt outstanding at the As Of date over net assets at the latest quarter end (${c.asOfQuarter ?? 'none filed'}).`, rows: [{ label: 'Debt outstanding', value: fmtUsd(c.debt) }, ...naRow] };
    case 'netDebtToEquity': return { title: 'Net debt to equity', value: fmtX(c.netDebtToEquity), formula: 'Debt outstanding less cash, over net assets.', rows: [{ label: 'Debt outstanding', value: fmtUsd(c.debt) }, ...(latest ? rows(latest, ['cash', 'netAssets']) : [])] };
    case 'assetCoverage':
    case 'assetCoverageWithPreferred': {
      const withPref = which === 'assetCoverageWithPreferred';
      return {
        title: withPref ? 'Asset coverage of debt and preferred' : 'Asset coverage', value: fmtPct(withPref ? c.assetCoverageWithPreferred : c.assetCoverage, 0),
        formula: `Net assets plus debt counted in asset coverage plus preferred stock, over ${withPref ? 'that debt and the preferred stock' : 'that debt'}. SBA debentures (${fmtUsd(c.sbaDebt)}) are left out under SEC exemptive relief. The 1940 Act minimum for this BDC is ${fmtPct(c.minAssetCoverage, 0)}.`,
        rows: [...naRow, ...instrumentRows(c.instruments.filter((i) => i.inAssetCoverage !== false))],
      };
    }
    case 'debtCapacity': return { title: 'Debt capacity under asset coverage', value: fmtUsd(c.debtCapacity), formula: `The debt the BDC could add, at today\'s net assets, before asset coverage falls to ${fmtPct(c.minAssetCoverage, 0)}: (net assets + preferred - (minimum - 1) x covered debt) / (minimum - 1).`, rows: [...naRow, { label: 'Debt counted in asset coverage', value: fmtUsd(c.coveredDebt) }, { label: 'Preferred stock', value: fmtUsd(c.preferred) }] };
    case 'navCushionPct': return { title: 'NAV cushion', value: fmtPct(c.navCushionPct, 0), formula: `How far net assets could fall, with debt unchanged, before asset coverage reaches ${fmtPct(c.minAssetCoverage, 0)}.`, rows: [...naRow, { label: 'Debt counted in asset coverage', value: fmtUsd(c.coveredDebt) }, { label: 'Preferred stock', value: fmtUsd(c.preferred) }] };
    case 'weightedFixedCouponPct': return { title: 'Weighted fixed coupon', value: fmtPct(c.weightedFixedCouponPct, 2), formula: 'Coupons of fixed-rate debt, weighted by amount outstanding.', rows: debtList.filter((i) => !i.floating).map((i) => ({ label: i.name, sub: fmtUsd(i.outstanding), value: fmtPct(i.couponPct, 3), bind: onInstrument(i, 'couponPct', 'Coupon') })) };
    case 'weightedFloatingSpreadBps': return { title: 'Weighted floating spread', value: `${Math.round(c.weightedFloatingSpreadBps ?? 0)} bps`, formula: 'Spreads of floating-rate debt over its benchmark, weighted by amount outstanding.', rows: debtList.filter((i) => i.floating).map((i) => ({ label: i.name, sub: fmtUsd(i.outstanding), value: `${i.spreadBps ?? '—'} bps`, bind: onInstrument(i, 'spreadBps', 'Spread') })) };
    case 'weightedYearsToMaturity': return { title: 'Weighted years to maturity', value: `${(c.weightedYearsToMaturity ?? 0).toFixed(1)} yrs`, formula: 'Years from the As Of date to each borrowing\'s maturity, weighted by amount outstanding.', rows: debtList.map((i) => ({ label: i.name, sub: fmtUsd(i.outstanding), value: i.maturity ?? '—', bind: onInstrument(i, 'maturity', 'Maturity') })) };
    case 'dueWithinYear': return { title: 'Due within a year', value: fmtUsd(c.dueWithinYear), formula: 'Instruments maturing within twelve months of the As Of date.', rows: instrumentRows(c.instruments.filter((i) => i.dueWithinYear)) };
    case 'reportedDifference': return { title: 'Instruments against the latest filing', value: fmtUsd(c.reportedDifference), formula: `Debt on the instruments at the As Of date less the debt the BDC reported at ${c.asOfQuarter ?? 'its latest quarter end'}. Not zero means a borrowing moved since the quarter end, or an instrument is missing.`, rows: [{ label: 'Debt on the instruments', value: fmtUsd(c.debt) }, ...(latest ? rows(latest, ['debt']) : [])] };
    default: return { title: which, formula: '' };
  }
}

export function layerHow(c: CapitalStructure, layer: string, latest: Quarter | null): Derivation {
  const s = c.stack.find((x) => x.layer === layer);
  if (layer === 'EQUITY') return { title: 'Common equity', value: fmtUsd(s?.amount), formula: `Net assets at the latest quarter end: ${fmtPct(s?.sharePct, 0)} of the capitalization.`, rows: latest ? rows(latest, ['netAssets']) : [] };
  return { title: s?.label ?? layer, value: fmtUsd(s?.amount), formula: `Instruments in this layer, added up: ${fmtPct(s?.sharePct, 0)} of debt, preferred and common equity together.`, rows: instrumentRows(c.instruments.filter((i) => i.layer === layer)) };
}

export function instrumentShareHow(c: CapitalStructure, i: Instrument): Derivation {
  return { title: `Share of debt and preferred, ${i.name}`, value: fmtPct(i.sharePct), formula: 'Outstanding over all debt and preferred stock outstanding.', rows: [{ label: i.name, value: fmtUsd(i.outstanding), bind: onInstrument(i, 'outstanding', 'Outstanding') }, { label: 'Debt and preferred', value: fmtUsd(c.debt + c.preferred) }] };
}

export function undrawnHow(i: Instrument): Derivation {
  return { title: `Undrawn, ${i.name}`, value: fmtUsd(i.undrawn), formula: 'Commitment less drawn.', rows: [{ label: 'Commitment', value: fmtUsd(i.commitment), bind: onInstrument(i, 'commitment', 'Commitment') }, { label: 'Drawn', value: fmtUsd(i.outstanding), bind: onInstrument(i, 'outstanding', 'Drawn') }] };
}

export function yearsHow(i: Instrument, asOf: string): Derivation {
  return { title: `Years to maturity, ${i.name}`, value: `${(i.yearsToMaturity ?? 0).toFixed(1)} yrs`, formula: `From the As Of date (${asOf}) to maturity.`, rows: [{ label: 'Maturity', value: i.maturity ?? '—', bind: onInstrument(i, 'maturity', 'Maturity') }] };
}

export function ladderHow(c: CapitalStructure, year: string): Derivation {
  const list = c.instruments.filter((i) => i.maturity?.startsWith(year) && (i.outstanding ?? 0) > 0);
  return { title: `Maturing in ${year}`, value: fmtUsd(c.ladder.find((l) => l.year === year)?.amount), formula: 'Instruments outstanding that mature in the year, added up.', rows: instrumentRows(list) };
}

// ---------- tax ----------

export function taxYearHow(y: TaxYear, quarters: Quarter[], field: keyof TaxYear): Derivation {
  const list = quarters.filter((q) => q.periodEnd.startsWith(y.year) || (field && false));
  const base = { title: `Tax year ${y.year}`, value: '' };
  const qRows = (f: QuarterField) => list.flatMap((q) => rows(q, [f]));
  switch (field) {
    case 'taxableIncome': return { ...base, title: `Estimated taxable income, ${y.year}`, value: fmtUsd(y.taxableIncome), formula: 'The BDC\'s estimate of investment company taxable income for each quarter of the tax year on file, added up.', rows: qRows('taxableIncome') };
    case 'distributions': return { ...base, title: `Dividends declared, ${y.year}`, value: fmtUsd(y.distributions), formula: 'Each quarter\'s dividends per share times its shares outstanding, added up.', rows: list.map((q) => ({ label: `Dividends declared, ${q.label}`, sub: `${fmtPs(q.perShare.dividendTotal)} x ${fmtShares(q.sharesOutstanding)}`, value: fmtUsd(q.distributions) })) };
    case 'distributedPct': return { ...base, title: `Paid out, ${y.year}`, value: fmtPct(y.distributedPct, 0), formula: 'Dividends declared for the year over estimated taxable income.', rows: [{ label: 'Dividends declared', value: fmtUsd(y.distributions) }, { label: 'Estimated taxable income', value: fmtUsd(y.taxableIncome) }] };
    case 'requirement90': return { ...base, title: `90% distribution requirement, ${y.year}`, value: fmtUsd(y.requirement90), formula: 'A RIC must distribute at least 90% of its investment company taxable income for the year (Code section 852(a)). Dividends declared in the next year before the return is due count back (spillback).', rows: [{ label: 'Estimated taxable income', value: fmtUsd(y.taxableIncome) }, { label: 'Declared in the year', value: fmtUsd(y.distributions) }, { label: 'Spillback counted from the next year', value: fmtUsd(y.spillback) }] };
    case 'spillback': return { ...base, title: `Spillback, ${y.year}`, value: fmtUsd(y.spillback), formula: 'Dividends declared in the first three quarters of the next tax year, counted toward this year only as far as the 90% requirement still needs them.' };
    case 'exciseRequired':
    case 'exciseShortfall':
    case 'exciseTaxEstimate': return {
      ...base, title: `Excise tax test, ${y.year}`, value: fmtUsd(field === 'exciseRequired' ? y.exciseRequired : field === 'exciseShortfall' ? y.exciseShortfall : y.exciseTaxEstimate),
      formula: 'To avoid the 4% excise tax (Code section 4982) a RIC must distribute 98% of its ordinary income and 98.2% of its capital gain net income in the calendar year. The shortfall is what it did not; the tax is 4% of the shortfall, shown for a complete year only.',
      rows: [{ label: 'Estimated taxable income', value: fmtUsd(y.taxableIncome) }, { label: 'Net capital gain income', value: fmtUsd(y.capitalGain) }, { label: 'Required (98% and 98.2%)', value: fmtUsd(y.exciseRequired) }, { label: 'Declared in the year', value: fmtUsd(y.distributions) }],
    };
    case 'spilloverEnd':
    case 'spilloverPerShare':
    case 'spilloverQuarters': {
      const last = list[list.length - 1];
      return {
        ...base, title: `Spillover income at the end of ${y.year}${y.complete ? '' : ' so far'}`, value: field === 'spilloverEnd' ? fmtUsd(y.spilloverEnd) : field === 'spilloverPerShare' ? fmtPs(y.spilloverPerShare) : `${(y.spilloverQuarters ?? 0).toFixed(1)} quarters`,
        formula: 'Taxable income earned and not yet paid out, as the BDC reports it, over shares outstanding; and how many quarters of the base dividend it would pay.',
        rows: last ? rows(last, ['spillover', 'sharesOutstanding', 'divBasePs']) : [],
      };
    }
    default: return { ...base, formula: '' };
  }
}

/** A test's amounts, each opening the quarter figure it read. */
const testRows = (t: RegulatoryTest): NonNullable<Derivation['rows']> => t.terms.map((term) => {
  const shown = term.value == null ? '—' : term.attributeCode?.endsWith('_PCT') ? fmtPct(term.value) : fmtUsd(term.value);
  return {
    label: `${term.side === 'denominator' ? 'Over: ' : ''}${term.sign < 0 ? 'less ' : ''}${term.label}`,
    sub: t.quarterLabel ?? undefined,
    value: shown,
    bind: t.quarterId && term.attributeCode
      ? { entityId: t.quarterId, entityName: t.quarterLabel ?? 'Quarter', domainCode: 'BDC_QUARTER', code: term.attributeCode, name: `${term.label}, ${t.quarterLabel ?? ''}` }
      : null,
  };
});

const scoredWords = (t: RegulatoryTest) => t.scoredAsOf
  ? `Scored by the compliance rule ${t.ruleCode} as of ${t.scoredAsOf}, reading ${t.quarterLabel ?? 'the latest quarter filed by then'}${t.behind ? ' (a later quarter is on file and not scored yet)' : ''}.`
  : `The compliance rule ${t.ruleCode} has no result for this fund by the As Of date.`;

/** A test's value and cushion: the compliance result, and the quarter figures it read. */
export function testHow(t: RegulatoryTest): Derivation {
  const lim = t.limit == null ? 'no target' : `${t.direction === 'MIN' ? 'a minimum' : 'a maximum'} of ${fmtPct(t.limit, 0)}`;
  return {
    title: `${t.label}${t.quarterLabel ? `, ${t.quarterLabel}` : ''}`, value: fmtPct(t.value),
    formula: `${t.rule} ${scoredWords(t)} Against ${lim}${t.warning != null ? `, with a warning at ${fmtPct(t.warning, 0)}` : ''}. The cushion is ${t.direction === 'MIN' ? 'the value less the minimum' : 'the maximum less the value'}; under 0 fails.`,
    rows: testRows(t),
  };
}

/** A test's limit: the fund's own target for the rule. */
export function testLimitHow(t: RegulatoryTest): Derivation {
  return {
    title: `${t.label} limit`, value: t.limit == null ? '—' : fmtPct(t.limit, 0),
    formula: `The fund's own target for the compliance rule ${t.ruleCode}${t.statute ? ` (${t.statute})` : ''}: ${t.direction === 'MIN' ? 'at least' : 'at most'} ${t.limit == null ? '—' : fmtPct(t.limit, 0)}${t.warning != null ? `, with a warning at ${fmtPct(t.warning, 0)}` : ''}, as the result stored it. Change it on the Compliance page under the rule's targets.`,
  };
}

export function flagHow(text: string, tab: string): Derivation {
  return { title: 'Why this is flagged', formula: `${text} Worked out from the figures on the ${tab} tab; right-click them there for their sources.` };
}

// ---------- returns ----------

export function totalReturnHow(book: Book, q: Quarter, which: 'nav' | 'market'): Derivation {
  const p = prior(book, q);
  const value = fmtPct(q.totalReturn[which], 2);
  if (which === 'nav') {
    return {
      title: `NAV total return, ${q.label}`, value,
      formula: 'NAV per share at the end of the quarter, less NAV per share at the start, plus the dividends declared for the quarter, over NAV per share at the start. The street calls it economic return.',
      rows: [
        { label: 'NAV per share at the start', sub: p?.label, value: fmtPs(q.perShare.priorNav) },
        { label: 'NAV per share at the end', sub: q.label, value: fmtPs(q.perShare.nav) },
        { label: 'Dividends declared per share', sub: q.label, value: fmtPs(q.perShare.dividendTotal) },
      ],
    };
  }
  return {
    title: `Market total return, ${q.label}`, value,
    formula: 'Closing share price less the price a quarter earlier, plus the dividends declared for the quarter, over the price a quarter earlier.',
    rows: [...(p ? rows(p, ['sharePrice']) : []), ...rows(q, ['sharePrice']), { label: 'Dividends declared per share', sub: q.label, value: fmtPs(q.perShare.dividendTotal) }],
  };
}

export function periodHow(book: Book, period: ReturnPeriod, which: 'nav' | 'market', annualized = false): Derivation {
  const list = book.quarters.filter((q) => q.totalReturn[which] != null).slice(-period.quarters);
  const v = annualized ? (which === 'nav' ? period.navAnnualized : period.marketAnnualized) : period[which];
  return {
    title: `${which === 'nav' ? 'NAV' : 'Market'} total return${annualized ? ', a year at a time' : ''}, ${period.label}`, value: fmtPct(v, 2),
    formula: `Each quarter's return, compounded: (1 + r1) x (1 + r2) ... less one${annualized ? `, then taken to the power of one over the ${(period.quarters / 4).toFixed(2)} years it covers` : ''}.`,
    rows: list.map((q) => ({ label: q.label, value: fmtPct(q.totalReturn[which], 2) })),
  };
}

// ---------- the fund's portfolio ----------

const onPosition = (p: Position, field: keyof typeof POSITION_ATTR, name: string) =>
  field === 'sector'
    ? (p.issuerId ? { entityId: p.issuerId, entityName: p.issuer, domainCode: 'ISSUER', code: POSITION_ATTR.sector, name: `Sector, ${p.issuer}` } : null)
    : { entityId: p.id, entityName: p.name, domainCode: 'POSITION', code: POSITION_ATTR[field], name: `${name}, ${p.name}` };
export { onPosition };

export function positionGainHow(p: Position): Derivation {
  return {
    title: `Gain, ${p.name}`, value: fmtUsd(p.gain), formula: 'Fair value plus income received and realized proceeds, less cost.',
    rows: [
      { label: 'Fair value', value: fmtUsd(p.fairValue), bind: onPosition(p, 'fairValue', 'Fair value') },
      { label: 'Income', value: fmtUsd(p.income), bind: onPosition(p, 'income', 'Income') },
      { label: 'Realized', value: fmtUsd(p.realized), bind: onPosition(p, 'realized', 'Realized gain') },
      { label: 'less cost', value: fmtUsd(p.cost), bind: onPosition(p, 'cost', 'Cost') },
    ],
  };
}

export function positionMoicHow(p: Position): Derivation {
  return { ...positionGainHow(p), title: `MOIC, ${p.name}`, value: fmtX(p.moic), formula: 'Fair value plus income and realized proceeds, over cost.' };
}

const positionRows = (list: Position[], field: 'fairValue' | 'cost') =>
  list.map((p) => ({ label: p.name, sub: p.sector, value: fmtUsd(p[field]), bind: onPosition(p, field, field === 'cost' ? 'Cost' : 'Fair value') }));

export function positionTotalHow(list: Position[], field: 'cost' | 'fairValue' | 'income' | 'realized' | 'gain'): Derivation {
  const label = { cost: 'Cost', fairValue: 'Fair value', income: 'Income', realized: 'Realized', gain: 'Gain' }[field];
  const total = list.reduce((a, p) => a + p[field], 0);
  return {
    title: `Total ${label.toLowerCase()}`, value: fmtUsd(total), formula: `${label} of every position, added up.`,
    rows: list.slice(0, 40).map((p) => ({ label: p.name, value: fmtUsd(p[field]), bind: field === 'gain' ? null : onPosition(p, field, label) })),
    more: Math.max(0, list.length - 40),
  };
}

const GROUP_WORD = { strategy: 'strategy', sector: 'sector', issuer: 'issuer' } as const;
const inGroup = (p: Position, group: keyof typeof GROUP_WORD, bar: Bar) => (group === 'strategy' ? p.strategy : group === 'sector' ? p.sector : p.issuer) === bar.label;

export function barHow(pf: Portfolio, group: keyof typeof GROUP_WORD, bar: Bar, which: 'amount' | 'share' | 'limit' | 'status'): Derivation {
  const list = pf.positions.filter((p) => p.active && inGroup(p, group, bar));
  if (which === 'limit' || which === 'status') {
    return {
      title: `${bar.label}: ${which === 'limit' ? 'limit' : 'against its limit'}`, value: which === 'limit' ? fmtPct(bar.limitPct, 0) : bar.status,
      formula: bar.ruleCode
        ? `The hard limit of compliance rule ${bar.ruleCode} for this ${GROUP_WORD[group]}. OVER is above the hard limit, NEAR above its warning level. Change it on the fund page's Exposure tab or the rule.`
        : `No compliance rule limits this ${GROUP_WORD[group]}.`,
      rows: [{ label: 'Share of investments', value: fmtPct(bar.sharePct) }],
    };
  }
  return {
    title: `${bar.label}, ${which === 'amount' ? 'exposure' : 'share of investments'}`, value: which === 'amount' ? fmtUsd(bar.amount) : fmtPct(bar.sharePct),
    formula: which === 'amount'
      ? `Fair value of the active positions in this ${GROUP_WORD[group]}, added up.`
      : `Fair value in this ${GROUP_WORD[group]} over investments at fair value (${fmtUsd(pf.investmentsFairValue)}).`,
    rows: positionRows(list, 'fairValue'),
  };
}

export function portfolioHow(pf: Portfolio, which: 'activePositions' | 'sectorCount' | 'floatingRatePct' | 'weightedLeverage' | 'weightedMark' | 'investmentsFairValue'): Derivation {
  const active = pf.positions.filter((p) => p.active);
  switch (which) {
    case 'activePositions': return { title: 'Active positions', value: String(pf.activePositions), formula: 'Positions in the fund that are still held.', rows: positionRows(active, 'fairValue') };
    case 'sectorCount': return { title: 'Sectors', value: String(pf.sectorCount), formula: 'Distinct sectors of the issuers of the active positions.', rows: pf.exposure.sector.map((b) => ({ label: b.label, value: fmtUsd(b.amount) })) };
    case 'floatingRatePct': return { title: 'Floating rate', value: fmtPct(pf.floatingRatePct, 0), formula: 'Fair value of floating-rate positions over all active positions at fair value.', rows: positionRows(active.filter((p) => p.floating), 'fairValue') };
    case 'investmentsFairValue': return { title: 'Investments at fair value', value: fmtUsd(pf.investmentsFairValue), formula: 'Fair value of the active positions, added up.', rows: positionRows(active, 'fairValue') };
    default: {
      const field = which === 'weightedLeverage' ? 'leverage' : 'mark';
      return {
        title: which === 'weightedLeverage' ? 'Weighted leverage' : 'Weighted mark', value: which === 'weightedLeverage' ? fmtX(pf.weightedLeverage, 1) : (pf.weightedMark ?? 0).toFixed(1),
        formula: `Each active position's ${field === 'leverage' ? 'net debt to EBITDA at close' : 'administrator mark'}, weighted by its fair value.`,
        rows: active.filter((p) => p[field] != null).map((p) => ({ label: p.name, sub: fmtUsd(p.fairValue), value: field === 'leverage' ? fmtX(p.leverage, 1) : (p.mark ?? 0).toFixed(1), bind: onPosition(p, field, field === 'leverage' ? 'Leverage' : 'Administrator mark') })),
      };
    }
  }
}

export function forecastHow(pf: Portfolio, row: string, index: number): Derivation {
  return { title: `${row}, ${pf.forecastLabels[index]}`, value: fmtUsd(pf.forecastRows.find((r) => r.label === row)?.cells[index]?.amount), formula: 'Worked out by the fund page\'s cash forecast from the rows above it in the same quarter.' };
}

// ---------- liquidity ----------

export function liquidityHow(book: Book, l: Liquidity, which: 'sources' | 'uses' | 'coverage' | 'undrawn' | 'nextDividend' | 'dueWithinYear'): Derivation {
  const q = book.latest;
  const c = book.capital;
  const fund = book.fund;
  const sourceRows = [
    ...(q ? rows(q, ['cash']) : []),
    ...l.facilities.map((f) => ({ label: `Undrawn, ${f.name}`, sub: `${fmtUsd(f.drawn)} drawn of ${fmtUsd(f.commitment)}`, value: fmtUsd(f.undrawn) })),
  ];
  const useRows = [
    { label: 'Unfunded commitments to portfolio companies', value: fmtUsd(l.unfundedCommitments), bind: fund ? onFund(fund, 'unfundedCommitments', 'Unfunded borrower commitments') : null },
    { label: 'Borrowings due within a year', value: fmtUsd(l.dueWithinYear) },
    { label: 'One quarter\'s dividend at the latest rate', value: fmtUsd(l.nextDividend) },
  ];
  switch (which) {
    case 'sources': return { title: 'Liquidity sources', value: fmtUsd(l.sources), formula: 'Cash at the latest quarter end plus what is undrawn on each credit facility.', rows: sourceRows };
    case 'undrawn': return { title: 'Undrawn on the facilities', value: fmtUsd(l.undrawn), formula: 'Commitment less drawn, on each credit facility.', rows: sourceRows.slice(q ? 1 : 0) };
    case 'uses': return { title: 'Calls on liquidity within a year', value: fmtUsd(l.uses), formula: 'Commitments to portfolio companies not yet funded, borrowings that mature within a year, and one quarter\'s dividend at the latest rate.', rows: useRows };
    case 'dueWithinYear': return c ? capitalHow(c, 'dueWithinYear', q) : { title: 'Due within a year', formula: '' };
    case 'nextDividend': return q ? distributionsHow(q) : { title: 'Dividend', formula: '' };
    default: return { title: 'Liquidity coverage', value: fmtX(l.coverage), formula: 'Sources over uses. Below 1.0x the BDC would need new financing, asset sales or a smaller dividend to meet the year\'s calls.', rows: [{ label: 'Sources', value: fmtUsd(l.sources) }, { label: 'Uses', value: fmtUsd(l.uses) }] };
  }
}

export function facilityHow(f: Liquidity['facilities'][number], which: 'undrawn' | 'utilization'): Derivation {
  return {
    title: `${which === 'undrawn' ? 'Undrawn' : 'Utilization'}, ${f.name}`, value: which === 'undrawn' ? fmtUsd(f.undrawn) : fmtPct(f.utilizationPct, 0),
    formula: which === 'undrawn' ? 'Commitment less drawn.' : 'Drawn over commitment.',
    rows: [
      { label: 'Commitment', value: fmtUsd(f.commitment), bind: onInstrument({ id: f.id, name: f.name, domain: 'CREDIT_FACILITY' }, 'commitment', 'Commitment') },
      { label: 'Drawn', value: fmtUsd(f.drawn), bind: onInstrument({ id: f.id, name: f.name, domain: 'CREDIT_FACILITY' }, 'outstanding', 'Drawn') },
    ],
  };
}
