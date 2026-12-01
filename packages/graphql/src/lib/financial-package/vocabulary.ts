/**
 * The words finance packages use for the same thing.
 *
 * These are phrases, not field codes. A label is matched to a field when the
 * label and the field's own name (or one of its stored aliases) fall in the
 * same group, so the groups work for whatever fields a client has. A match
 * made this way is never silent: it is reported as a line the borrower renamed,
 * for a person to confirm and keep as an alias.
 */

import { normalizeLabel, tokensOf } from '../statement-template/normalize';

export const PHRASE_GROUPS: string[][] = [
  ['revenue', 'revenues', 'sales', 'net sales', 'total revenue', 'total revenues', 'net revenue', 'net revenues', 'turnover', 'total net revenue'],
  ['cost of revenue', 'cost of revenues', 'cost of sales', 'cost of goods sold', 'cogs', 'direct costs', 'cost of services'],
  ['gross profit', 'gross margin dollars', 'gross income'],
  ['sales and marketing', 'selling and marketing', 'selling', 'sales marketing', 's m'],
  ['research and development', 'r d', 'product development', 'research development'],
  ['general and administrative', 'g a', 'general administrative', 'administrative expenses'],
  ['selling general and administrative', 'sg a', 'sga', 'selling general administrative'],
  ['total operating expenses', 'operating expenses', 'opex', 'total opex', 'total operating costs'],
  ['operating income', 'operating profit', 'ebit', 'income from operations', 'operating income ebit', 'operating earnings'],
  ['depreciation and amortization', 'd a', 'depreciation amortization', 'depreciation and amortisation', 'depreciation'],
  ['interest expense', 'interest', 'finance costs', 'net interest expense', 'interest expense net', 'cash interest expense', 'consolidated cash interest expense', 'consolidated interest expense'],
  ['pre tax income', 'income before taxes', 'income before income taxes', 'profit before tax', 'earnings before taxes', 'pretax income'],
  ['income tax', 'income taxes', 'income tax expense', 'provision for income taxes', 'tax expense', 'taxes', 'cash taxes', 'taxes paid'],
  ['net income', 'net earnings', 'net profit', 'profit for the period', 'consolidated net income', 'net income loss'],
  ['cash and equivalents', 'cash and cash equivalents', 'cash', 'total cash', 'cash balance'],
  ['unrestricted cash', 'unrestricted cash and cash equivalents', 'free cash balance'],
  ['accounts receivable', 'trade receivables', 'receivables', 'accounts receivable net', 'trade accounts receivable'],
  ['prepaid expenses', 'prepaids', 'prepaid expenses and other current assets'],
  ['property and equipment net', 'property plant and equipment', 'property plant and equipment net', 'pp e', 'fixed assets', 'net fixed assets'],
  ['goodwill and intangibles', 'goodwill and intangible assets', 'goodwill and other intangibles', 'intangible assets and goodwill'],
  ['accounts payable', 'trade payables', 'payables', 'trade accounts payable'],
  ['accrued liabilities', 'accrued expenses', 'accruals', 'accrued expenses and other liabilities'],
  ['deferred revenue', 'unearned revenue', 'contract liabilities', 'deferred income'],
  ['term loan', 'term loans', 'term debt', 'senior term loan', 'term loan outstanding', 'long term debt', 'senior secured term loan'],
  ['letters of credit', 'letters of credit outstanding', 'lc outstanding', 'outstanding letters of credit'],
  ['capital expenditures', 'capex', 'capital expenditure', 'purchases of property and equipment', 'unfinanced capital expenditures', 'purchase of fixed assets'],
  ['cash from operations', 'net cash from operating activities', 'net cash provided by operating activities', 'operating cash flow', 'cash flow from operations', 'cash flows from operating activities'],
  ['cash from investing', 'net cash used in investing activities', 'net cash from investing activities', 'investing cash flow'],
  ['cash from financing', 'net cash used in financing activities', 'net cash from financing activities', 'financing cash flow'],
  ['term loan amortization', 'scheduled principal payments', 'scheduled amortization', 'repayment of term loan', 'repayment of term debt', 'repayments of term debt', 'principal payments', 'scheduled debt amortization', 'repayment of long term debt', 'repayment of borrowings'],
  ['net change in cash', 'net increase in cash', 'net increase decrease in cash', 'change in cash'],
  ['beginning cash', 'cash at beginning of period', 'opening cash', 'beginning cash balance'],
  ['ending cash', 'cash at end of period', 'closing cash', 'ending cash balance'],
  ['stock compensation', 'stock based compensation', 'share based compensation', 'equity compensation', 'non cash stock compensation', 'equity based compensation', 'stock comp'],
  ['run rate cost savings', 'pro forma cost savings', 'cost savings', 'synergies', 'run rate synergies', 'expected cost savings'],
  ['restructuring charges', 'restructuring costs', 'restructuring', 'restructuring expenses', 'severance and restructuring'],
  ['transaction costs', 'transaction expenses', 'deal costs', 'transaction related costs', 'financing costs expensed'],
  ['restricted cash', 'cash held in escrow', 'restricted cash and equivalents'],
  ['retained earnings', 'accumulated deficit', 'retained earnings accumulated deficit'],
  ['total equity', 'shareholders equity', 'stockholders equity', 'total shareholders equity', 'members equity'],
];

/**
 * Words that change what a figure is. A label with one of these is not the field
 * without it: "Adjusted EBITDA" is not EBITDA, "LTM revenue" is not revenue.
 */
export const QUALIFIERS = new Set([
  'adjusted', 'pro', 'forma', 'normalized', 'normalised', 'underlying', 'recurring', 'covenant',
  'ltm', 'ttm', 'ytd', 'budget', 'forecast', 'prior', 'per', 'margin', 'ratio', 'days', 'percent',
  'growth', 'average', 'avg', 'cumulative', 'annualized', 'annualised', 'excluding', 'ex', 'before', 'after',
  // A movement in a balance is not the balance: "(Increase) decrease in prepaid expenses" is not prepaid expenses.
  'change', 'increase', 'decrease', 'movement',
]);

/** Words that say nothing about which figure it is: "Selling and marketing expense" is selling and marketing. */
const FILLER = new Set(['expense', 'expenses', 'cost', 'costs', 'net', 'outstanding', 'balance']);

/** The same words in any order, without filler: "Sales, net" and "Net sales" are one phrase. */
function bagOf(label: string): string {
  return tokensOf(label).filter((token) => !FILLER.has(token)).sort().join(' ');
}

const GROUP_OF = new Map<string, string>();
const BAG_OF = new Map<string, string>();
PHRASE_GROUPS.forEach((group, index) => {
  for (const phrase of group) {
    GROUP_OF.set(normalizeLabel(phrase), `g${index}`);
    const bag = bagOf(phrase);
    if (bag && !BAG_OF.has(bag)) BAG_OF.set(bag, `g${index}`);
  }
});

/** A movement written any of the ways statements write it: "(Increase) decrease in X", "Increase (decrease) in X", "Change in X". */
const MOVEMENT = /^\(?\s*(?:increase|decrease)\s*\)?\s*(?:\/\s*)?\(?\s*(?:increase|decrease)?\s*\)?\s*in\s+|^(?:net\s+)?change\s+in\s+|^movement\s+in\s+/i;

function groupOfPhrase(text: string): string | null {
  const key = normalizeLabel(text);
  if (GROUP_OF.has(key)) return GROUP_OF.get(key)!;
  const bag = bagOf(text);
  return bag ? BAG_OF.get(bag) ?? null : null;
}

/**
 * The phrase group a label falls in, or null. A movement in a balance falls in
 * that balance's group of movements, so "(Increase) decrease in trade
 * receivables" and "Change in accounts receivable" are one phrase.
 */
export function phraseGroup(label: string): string | null {
  const text = label.trim();
  // A phrase listed as it is ("Net increase in cash", "Net change in cash") is its own group.
  const listed = groupOfPhrase(text);
  if (listed) return listed;
  if (MOVEMENT.test(text)) {
    const balance = groupOfPhrase(text.replace(MOVEMENT, ''));
    return balance ? `change:${balance}` : null;
  }
  return groupOfPhrase(text);
}

/** The qualifying words a label carries that another label does not. */
export function extraQualifiers(label: string, other: string): string[] {
  const mine = new Set(tokensOf(label));
  const theirs = new Set(tokensOf(other));
  return [...mine].filter((token) => QUALIFIERS.has(token) && !theirs.has(token));
}

/* ------------------------------------------------------------ covenants */

export interface MetricWords {
  /** The platform's metric code, from its covenant model. */
  code: string;
  phrases: string[];
}

/** Words a credit agreement or certificate uses for each covenant metric the platform tests. */
export const METRIC_WORDS: MetricWords[] = [
  { code: 'NET_LEVERAGE', phrases: ['net leverage', 'net leverage ratio', 'net total leverage', 'consolidated net leverage', 'net debt to ebitda', 'total net leverage'] },
  { code: 'TOTAL_LEVERAGE', phrases: ['total leverage', 'total leverage ratio', 'leverage ratio', 'consolidated total leverage', 'total debt to ebitda', 'consolidated leverage'] },
  { code: 'INTEREST_COVERAGE', phrases: ['interest coverage', 'interest coverage ratio', 'ebitda to interest', 'interest cover', 'consolidated interest coverage'] },
  { code: 'FIXED_CHARGE_COVERAGE', phrases: ['fixed charge coverage', 'fixed charge coverage ratio', 'fccr', 'fixed charge cover', 'consolidated fixed charge coverage'] },
  { code: 'LIQUIDITY', phrases: ['liquidity', 'minimum liquidity', 'minimum cash', 'liquidity covenant'] },
];

/**
 * Covenants agreements commonly set that the platform does not test. A
 * certificate that certifies one is reported as a covenant the data model has
 * no place for.
 */
export const OTHER_COVENANT_WORDS: string[] = [
  'senior leverage', 'senior secured leverage', 'first lien leverage', 'secured leverage', 'senior net leverage',
  'debt service coverage', 'dscr', 'asset coverage', 'loan to value', 'ltv', 'minimum ebitda', 'maximum capital expenditures',
  'minimum net worth', 'tangible net worth', 'current ratio', 'recurring revenue leverage', 'minimum recurring revenue',
  'borrowing base', 'springing', 'debt to capitalization',
];

/** The metric a covenant's name is about: the longest phrase it contains. */
export function metricOf(text: string): { code: string | null; phrase: string } | null {
  const words = ` ${normalizeLabel(text)} `;
  let best: { code: string | null; phrase: string } | null = null;
  for (const metric of METRIC_WORDS) {
    for (const phrase of metric.phrases) {
      const key = ` ${normalizeLabel(phrase)} `;
      if (words.includes(key) && (!best || phrase.length > best.phrase.length)) best = { code: metric.code, phrase };
    }
  }
  for (const phrase of OTHER_COVENANT_WORDS) {
    const key = ` ${normalizeLabel(phrase)} `;
    // A covenant the platform does not test wins over a shorter phrase it does: "senior leverage" is not total leverage.
    if (words.includes(key) && (!best || phrase.length >= best.phrase.length)) best = { code: null, phrase };
  }
  return best;
}
