/**
 * The agent notice reader (docs/AGENT_NOTICES.md, "Read"): an agent's notice, in any layout, read into
 * what kind of notice it is and the global figures it states. Pure: the text comes from noticeText
 * (notice-text.ts), and nothing here reads the database.
 *
 * Layout-agnostic: a notice is read as lines, and each line as a label and a value however the agent
 * set them apart (a tab, a pipe, a colon, a run of spaces, a table cell). The labels each agent uses for
 * a field are listed once in FIELD_LABELS. Where a figure is only in a sentence ("will make a scheduled
 * amortization payment ... in the amount of USD 1,012,000.00"), a few phrases are read too. Every field
 * keeps the line it came from, its place in the text and how sure the reader is, so the review screen
 * can show it in the notice and a person can correct it.
 */

export const NOTICE_KINDS = ['RATE_SET', 'PAYDOWN', 'PREPAYMENT', 'RESTRUCTURING', 'INTEREST', 'PIK', 'FEE', 'OTHER'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const NOTICE_KIND_LABELS: Record<NoticeKind, string> = {
  RATE_SET: 'Rate set or rollover',
  PAYDOWN: 'Scheduled paydown',
  PREPAYMENT: 'Early paydown or prepayment',
  RESTRUCTURING: 'Amendment or restructuring',
  INTEREST: 'Interest payment',
  PIK: 'PIK capitalization',
  FEE: 'Fee',
  OTHER: 'Other notice',
};

/** The global figures a notice can state, each a field the reader looks for. */
export const NOTICE_FIELDS = [
  'agent', 'agentReference', 'borrower', 'facility', 'cusip', 'isin', 'loanxId', 'lender',
  'noticeDate', 'effectiveDate', 'paymentDate', 'periodStart', 'periodEnd', 'installmentDate',
  'benchmark', 'baseRate', 'spreadBps', 'floor', 'allInRate', 'days',
  'outstandingBefore', 'outstandingAfter', 'amount', 'interestAmount', 'pikAmount', 'feeAmount', 'premium', 'lenderShare',
  'currency',
] as const;
export type NoticeField = (typeof NOTICE_FIELDS)[number];

export const NOTICE_FIELD_LABELS: Record<NoticeField, string> = {
  agent: 'Agent', agentReference: 'Agent reference', borrower: 'Borrower', facility: 'Facility', cusip: 'CUSIP', isin: 'ISIN', loanxId: 'LoanX ID',
  lender: 'Addressed to', noticeDate: 'Notice date', effectiveDate: 'Effective date', paymentDate: 'Payment date', periodStart: 'Period starts',
  periodEnd: 'Period ends', installmentDate: 'Installment it pays', benchmark: 'Base rate index', baseRate: 'Base rate fixing', spreadBps: 'Margin',
  floor: 'Floor', allInRate: 'All-in rate', days: 'Days in period', outstandingBefore: 'Global outstanding before', outstandingAfter: 'Global outstanding after',
  amount: 'Principal amount', interestAmount: 'Interest (all lenders)', pikAmount: 'PIK capitalized', feeAmount: 'Fee', premium: 'Prepayment premium',
  lenderShare: 'Share stated for us', currency: 'Currency',
};

/** How a field is held: text, a day (YYYY-MM-DD), an amount, a rate in percent, basis points, or a count. */
export const FIELD_TYPES: Record<NoticeField, 'text' | 'date' | 'amount' | 'percent' | 'bps' | 'count'> = {
  agent: 'text', agentReference: 'text', borrower: 'text', facility: 'text', cusip: 'text', isin: 'text', loanxId: 'text', lender: 'text',
  noticeDate: 'date', effectiveDate: 'date', paymentDate: 'date', periodStart: 'date', periodEnd: 'date', installmentDate: 'date',
  benchmark: 'text', baseRate: 'percent', spreadBps: 'bps', floor: 'percent', allInRate: 'percent', days: 'count',
  outstandingBefore: 'amount', outstandingAfter: 'amount', amount: 'amount', interestAmount: 'amount', pikAmount: 'amount', feeAmount: 'amount',
  premium: 'amount', lenderShare: 'amount', currency: 'text',
};

export interface ReadField {
  /** The value as held: text, YYYY-MM-DD, or a number (amounts, percent, basis points, days). */
  value: string | number;
  /** The words in the notice it was read from. */
  raw: string;
  /** Line number (from 1) and the place in the text, for outlining it on the notice. */
  line: number;
  start: number;
  end: number;
  /** 0 to 1. A labelled value is surer than one found in a sentence or worked out from others. */
  confidence: number;
  how: 'label' | 'sentence' | 'worked out';
}

export interface ReadTranche { name: string; amount: number | null; spreadBps: number | null; maturity: string | null; line: number; start: number; end: number }

export interface NoticeReading {
  kind: NoticeKind;
  /** How sure the reader is of the kind, 0 to 1, and the words that decided it. */
  kindConfidence: number;
  kindWords: string[];
  /** Other kinds of event the notice also speaks of (a roll that also pays interest). */
  alsoMentions: NoticeKind[];
  fields: Partial<Record<NoticeField, ReadField>>;
  tranches: ReadTranche[];
  /** The notice says it revises or replaces an earlier one, and the reference it names, if any. */
  revises: { yes: boolean; reference: string | null };
  /** The notice carries payment or wire instructions. They are never taken from a notice. */
  paymentInstructions: string | null;
  /** The reader's version, so a notice read by an older reader can be read again. */
  readerVersion: number;
}

export const READER_VERSION = 1;

// ---------------------------------------------------------------------------------------------------
// Kind

/** Words that point to each kind, with their weight. A title line counts double. */
const KIND_WORDS: Record<Exclude<NoticeKind, 'OTHER'>, Array<[RegExp, number]>> = {
  RATE_SET: [[/\brate\s*(set|setting|fixing|notice|advice)\b/i, 3], [/\brollover\b|\broll[- ]over\b|\bcontinuation\b/i, 3], [/\bnew interest period\b|\binterest period commencing\b/i, 2], [/\b(benchmark|reference) rate\b/i, 1], [/\ball-?in rate\b/i, 1]],
  PAYDOWN: [[/\bscheduled (principal )?(re)?payment\b|\bscheduled amorti[sz]ation\b/i, 4], [/\bamorti[sz]ation (payment|installment)\b/i, 2], [/\bprincipal repayment\b/i, 2], [/\brepayment\b/i, 1]],
  PREPAYMENT: [[/\b(voluntary |optional |mandatory )?prepayment\b/i, 4], [/\bearly (re)?payment\b|\bahead of its due date\b|\bpaid in advance\b|\bearly paydown\b/i, 3], [/\binstall?ment (due|prepaid)\b/i, 1]],
  RESTRUCTURING: [[/\brestructur/i, 4], [/\bamendment no\.?\b|\bnotice of amendment\b/i, 3], [/\bexchang(e|ed) (in full|into)\b|\bexchange\b/i, 2], [/\bfirst[- ]out\b|\blast[- ]out\b/i, 2], [/\bnew tranches?\b|\btranches below\b/i, 2]],
  INTEREST: [[/\binterest payment notice\b|\binterest (is )?due\b|\bpayment of interest\b/i, 4], [/\binterest (amount|payable)\b/i, 2]],
  PIK: [[/\bpaid[- ]in[- ]kind\b|\bpik\b/i, 3], [/\bcapitali[sz]ed interest\b|\binterest (will be )?capitali[sz]ed\b/i, 4]],
  FEE: [[/\b(commitment|ticking|amendment|consent|agency|upfront) fee\b/i, 3], [/\bfee notice\b|\bfee (due|payable)\b/i, 3]],
};

// ---------------------------------------------------------------------------------------------------
// Field labels

/** The labels agents use for each field, matched against the whole label (case, punctuation and "the" aside). */
const FIELD_LABELS: Array<[NoticeField, RegExp]> = [
  ['agent', /^(administrative |facility |paying )?agent$|^agent name$/],
  ['agentReference', /^(our |agent |notice )?ref(erence)?( no\.?| number)?$|^notice (id|reference|no\.?)$/],
  ['borrower', /^(the )?borrower( name)?$|^obligor$|^issuer$|^company$/],
  ['facility', /^facility( name)?$|^tranche$|^loan$|^instrument$|^facility \/ tranche$|^re$/],
  ['cusip', /^cusip( no\.?)?$/],
  ['isin', /^isin$/],
  ['loanxId', /^loanx( id)?$|^lxid$|^markit (loanx )?id$/],
  ['lender', /^lender( name)?$|^to$|^addressee$|^for the account of$/],
  ['noticeDate', /^(notice )?date( of notice)?$|^notice date$|^date sent$/],
  ['effectiveDate', /^effective( date)?$|^value date$|^(re)?payment effective date$|^prepayment date$|^repayment date$|^transaction date$/],
  ['paymentDate', /^(next )?(interest )?payment date$|^pay date$|^date of payment$|^funding date$/],
  ['periodStart', /^(new )?(interest )?period (start|begins|from|commencing)$|^accrual start$/],
  ['periodEnd', /^(new )?(interest )?period (end|ends|to)$|^accrual end$|^maturity of period$/],
  ['installmentDate', /^installment( prepaid| date| due)?$|^amorti[sz]ation installment$|^scheduled (payment|installment) date$/],
  ['benchmark', /^benchmark$|^(base|reference|index) rate( index| name)?$|^index$/],
  ['baseRate', /^(benchmark|base|reference|index) rate( fixing| set| level| %)?$|^fixing$|^(term )?sofr( rate| fixing)?$|^reference rate fixing$/],
  ['spreadBps', /^(applicable )?margin$|^spread$|^applicable spread$/],
  ['floor', /^floor$|^(base|benchmark) rate floor$/],
  ['allInRate', /^all-?in (interest )?rate$|^total rate$|^interest rate$|^coupon$/],
  ['days', /^days( in period)?$|^number of days$|^day count days$/],
  ['outstandingBefore', /^(global |facility |aggregate )?(principal |amount |balance )?outstanding( principal)?( prior( to (re)?payment)?| before)?$|^facility (amount )?outstanding$|^facility balance before$|^principal outstanding$|^outstanding principal prior to (re)?payment$|^balance before$|^current (principal )?balance$/],
  ['outstandingAfter', /^(global |facility |aggregate )?(principal |balance )?outstanding( principal)? after( (re)?payment)?$|^facility balance after$|^outstanding principal after (re)?payment$|^balance after$|^new (principal )?balance$/],
  ['amount', /^(scheduled |total )?(principal )?(re)?payment( amount)?$|^(scheduled )?principal (re)?payment$|^prepayment amount$|^repayment amount$|^paydown amount$|^amount( repaid| prepaid)?$|^principal amount$/],
  ['interestAmount', /^interest( amount)?( due| payable)?( \(all lenders\)| all lenders)?$|^total interest( due)?$/],
  ['pikAmount', /^pik( interest)?( amount| capitali[sz]ed)?$|^capitali[sz]ed interest$|^interest capitali[sz]ed$/],
  ['feeAmount', /^(commitment |ticking |amendment |consent |agency )?fee( amount| due)?$/],
  ['premium', /^(prepayment )?premium$|^call premium$|^make-?whole$/],
  ['lenderShare', /^your share$|^(lender'?s?|our) (share|allocation|pro rata share)$|^amount (due )?to (you|lender)$/],
  ['currency', /^currency$|^ccy$/],
];

const normLabel = (label: string) => label.toLowerCase().replace(/[’']/g, "'").replace(/[*:.]+$/g, '').replace(/[()]/g, (ch) => ch).replace(/\s+/g, ' ').replace(/^the /, '').trim();

// ---------------------------------------------------------------------------------------------------
// Values

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');
const validDay = (y: number, m: number, d: number) => {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
};

/** Every day written in a piece of text, in order, each with where it is. US order for 12/31/2026. */
export function findDates(text: string): Array<{ day: string; index: number; length: number }> {
  const out: Array<{ day: string; index: number; length: number }> = [];
  const month = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const patterns: Array<[RegExp, (m: RegExpExecArray) => string | null]> = [
    [/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (m) => validDay(+m[1], +m[2], +m[3])],
    [new RegExp(`\\b(\\d{1,2})[- ]${month}[-, ]+(\\d{4})\\b`, 'gi'), (m) => validDay(+m[3], MONTHS[m[2].slice(0, 3).toLowerCase()] ?? MONTHS[m[2].slice(0, 4).toLowerCase()], +m[1])],
    [new RegExp(`\\b${month}\\.? (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})\\b`, 'gi'), (m) => validDay(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2])],
    [/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m) => validDay(+m[3], +m[1], +m[2])],
  ];
  for (const [pattern, parse] of patterns) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const day = parse(match);
      if (day && !out.some((row) => match!.index < row.index + row.length && row.index < match!.index + match![0].length)) out.push({ day, index: match.index, length: match[0].length });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Every amount in a piece of text, each with where it is: 1,012,000.00, USD 1.2m, (500.00) as negative. */
export function findAmounts(text: string): Array<{ amount: number; index: number; length: number; currency: string | null }> {
  const out: Array<{ amount: number; index: number; length: number; currency: string | null }> = [];
  const pattern = /(USD|EUR|GBP|CAD|AUD|\$|€|£)?\s?(\(?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d{2}|\d{4,}(?:\.\d+)?)(\)?)\s?(mm|m|million|bn|k)?\b\s?(USD|EUR|GBP|CAD|AUD)?/gi;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    // A year or a day written as digits is not an amount.
    if (/^\d{4}$/.test(match[3]) && !match[1] && !match[6]) continue;
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 1);
    const before = text.slice(Math.max(0, match.index - 1), match.index);
    if (after === '%' || after === '-' || after === '/' || before === '-' || before === '/') continue;
    let amount = Number(match[3].replace(/,/g, ''));
    const unit = (match[5] || '').toLowerCase();
    if (unit === 'm' || unit === 'mm' || unit === 'million') amount *= 1_000_000;
    if (unit === 'bn') amount *= 1_000_000_000;
    if (unit === 'k') amount *= 1_000;
    if (match[2] === '(' && match[4] === ')') amount = -amount;
    const symbol = (match[1] || match[6] || '').toUpperCase();
    const currency = symbol === '$' ? 'USD' : symbol === '€' ? 'EUR' : symbol === '£' ? 'GBP' : symbol || null;
    out.push({ amount: Math.round(amount * 100) / 100, index: match.index, length: match[0].trimEnd().length, currency });
  }
  return out;
}

/** A rate in percent: 4.1250%, 4.125 per cent. Basis points read as percent / 100. */
function findPercent(text: string): { value: number; index: number; length: number } | null {
  const match = /(-?\d+(?:\.\d+)?)\s?(%|per ?cent|percent|bps|bp|basis points)/i.exec(text);
  if (!match) return null;
  const n = Number(match[1]);
  return { value: /^b/i.test(match[2]) ? n / 100 : n, index: match.index, length: match[0].length };
}

/** A margin in basis points: S + 325 bps, SOFR + 4.50%, 7.00%, 700. */
function findBps(text: string): { value: number; index: number; length: number } | null {
  const bps = /(\d+(?:\.\d+)?)\s?(bps|bp|basis points)\b/i.exec(text);
  if (bps) return { value: Math.round(Number(bps[1])), index: bps.index, length: bps[0].length };
  const pct = /(\d+(?:\.\d+)?)\s?(%|per ?cent|percent)/i.exec(text);
  if (pct) return { value: Math.round(Number(pct[1]) * 100), index: pct.index, length: pct[0].length };
  const bare = /\b(\d{2,4})\b/.exec(text);
  if (bare && Number(bare[1]) >= 25 && Number(bare[1]) <= 2500) return { value: Number(bare[1]), index: bare.index, length: bare[0].length };
  return null;
}

/** The index a benchmark's words name, in the codes contracts use (CONTRACT_BASE_RATE). */
export function benchmarkCode(words: string): string | null {
  const text = words.toLowerCase();
  if (/compound/.test(text) && /sofr/.test(text)) return 'SOFR_COMPOUNDED';
  if (/average/.test(text) && /sofr/.test(text)) return 'SOFR_AVERAGE';
  const tenor = /(\d{1,2})\s?-?\s?(m|mo|month|months)\b/.exec(text);
  if (/sofr/.test(text)) return tenor ? `TERM_SOFR_${tenor[1]}M` : /term/.test(text) ? 'TERM_SOFR_3M' : 'SOFR_COMPOUNDED';
  if (/euribor/.test(text)) return `EURIBOR_${tenor ? tenor[1] : 3}M`;
  if (/sonia/.test(text)) return tenor ? `TERM_SONIA_${tenor[1]}M` : 'SONIA';
  if (/prime/.test(text)) return 'PRIME';
  if (/base rate|abr/.test(text)) return 'BASE_RATE';
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Lines

interface Line { number: number; start: number; text: string; label: string | null; value: string | null; valueStart: number }

/** Each line, split into a label and a value where it has one. */
function linesOf(text: string): Line[] {
  const out: Line[] = [];
  let at = 0;
  text.split('\n').forEach((raw, index) => {
    const start = at;
    at += raw.length + 1;
    const line = raw.replace(/\s+$/, '');
    let label: string | null = null;
    let value: string | null = null;
    let valueStart = start;
    // A tab, a pipe between cells, a colon, or a run of two or more spaces sets a label apart from its value.
    const split = /^\s*([^\t|:]{2,70}?)\s*(?:\t+|\s\|\s|:\s+|\s{2,})\s*(.+)$/.exec(line);
    if (split && !/^\s*(https?|mailto)$/i.test(split[1])) {
      label = split[1].trim();
      value = split[2].trim();
      valueStart = start + line.indexOf(split[2], split[1].length);
    }
    out.push({ number: index + 1, start, text: line, label, value, valueStart });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Reading

function field(value: string | number, raw: string, line: Line, start: number, confidence: number, how: ReadField['how']): ReadField {
  return { value, raw, line: line.number, start, end: start + raw.length, confidence, how };
}

/** A labelled value read by the field's type, or null when it does not hold one. */
function valueOf(name: NoticeField, line: Line): ReadField | null {
  const value = line.value || '';
  const type = FIELD_TYPES[name];
  if (type === 'text') {
    // A row of table headings ("Tranche  Principal amount  Margin") is not a value.
    if (/\t/.test(value)) return null;
    const clean = value.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 160) return null;
    // An agent's name never carries a reference number.
    if (name === 'agent' && /\bref(erence)?\b|\d{3,}/i.test(clean)) return null;
    return field(clean, value, line, line.valueStart, 0.95, 'label');
  }
  if (type === 'date') {
    const day = findDates(value)[0];
    return day ? field(day.day, value.slice(day.index, day.index + day.length), line, line.valueStart + day.index, 0.95, 'label') : null;
  }
  if (type === 'amount') {
    const amount = findAmounts(value)[0];
    return amount ? field(amount.amount, value.slice(amount.index, amount.index + amount.length), line, line.valueStart + amount.index, 0.95, 'label') : null;
  }
  if (type === 'percent') {
    const pct = findPercent(value);
    return pct ? field(pct.value, value.slice(pct.index, pct.index + pct.length), line, line.valueStart + pct.index, 0.95, 'label') : null;
  }
  if (type === 'bps') {
    const bps = findBps(value);
    return bps ? field(bps.value, value.slice(bps.index, bps.index + bps.length), line, line.valueStart + bps.index, 0.9, 'label') : null;
  }
  const count = /\b(\d{1,4})\b/.exec(value);
  return count ? field(Number(count[1]), count[0], line, line.valueStart + count.index, 0.9, 'label') : null;
}

/** Read a notice's text. */
export function readNotice(text: string, context: { subject?: string | null; from?: string | null } = {}): NoticeReading {
  const lines = linesOf(text);
  const fields: NoticeReading['fields'] = {};
  const put = (name: NoticeField, read: ReadField | null) => {
    if (!read) return;
    const had = fields[name];
    if (!had || had.confidence < read.confidence) fields[name] = read;
  };

  // 1. Labelled values. A label may name a period with both ends ("New interest period  31-Dec-2026 to 31-Mar-2027").
  for (const line of lines) {
    if (!line.label || !line.value) continue;
    const label = normLabel(line.label);
    if (/(interest|accrual|new|current)? ?period$/.test(label) && !/ends?$/.test(label)) {
      const days = findDates(line.value);
      if (days.length >= 2) {
        put('periodStart', field(days[0].day, line.value.slice(days[0].index, days[0].index + days[0].length), line, line.valueStart + days[0].index, 0.95, 'label'));
        put('periodEnd', field(days[1].day, line.value.slice(days[1].index, days[1].index + days[1].length), line, line.valueStart + days[1].index, 0.95, 'label'));
        continue;
      }
    }
    if (/current (interest )?period ends?$/.test(label)) {
      const read = valueOf('periodStart', line);
      if (read) put('periodStart', { ...read, confidence: 0.85 });
      continue;
    }
    // A benchmark line names the index; a value with a percent sign is the fixing.
    for (const [name, pattern] of FIELD_LABELS) {
      if (!pattern.test(label)) continue;
      if (name === 'benchmark' && /%/.test(line.value)) { put('baseRate', valueOf('baseRate', line)); break; }
      if (name === 'baseRate' && !/%|\d/.test(line.value)) { put('benchmark', valueOf('benchmark', line)); break; }
      if (name === 'facility' && label === 're') {
        // "Re: Quillon Holdings - Term Loan B": the borrower before the dash, the facility after.
        const parts = line.value.split(/\s+[-–—]\s+/);
        if (parts.length >= 2) {
          put('borrower', field(parts[0].trim(), parts[0], line, line.valueStart, 0.8, 'label'));
          const facility = parts.slice(1).join(' - ').replace(/\(.*\)$/, '').trim();
          put('facility', field(facility, facility, line, line.valueStart + line.value.indexOf(parts[1]), 0.8, 'label'));
        }
        break;
      }
      put(name, valueOf(name, line));
      break;
    }
  }

  // 2. The headers of an email, and lines that name the agent in a sentence or a letterhead.
  const whole = `${context.subject || ''}\n${text}`;
  if (!fields.agent) {
    const asAgent = /([A-Z][A-Za-z&.,' -]{2,60}?),? as (Administrative|Facility|Paying)? ?Agent/.exec(text);
    const line = asAgent ? lines.find((row) => row.start <= asAgent.index && asAgent.index < row.start + row.text.length + 1) : null;
    if (asAgent && line) put('agent', field(asAgent[1].trim(), asAgent[1], line, asAgent.index, 0.85, 'sentence'));
    else {
      // A letterhead: the first line in capitals that names an agency.
      const head = lines.slice(0, 6).find((row) => /\b(agency|agent|loan services|trust)\b/i.test(row.text) && row.text.replace(/[^A-Z]/g, '').length >= 8);
      if (head) {
        const name = head.text.split(/\s[|—–-]\s|\s{2,}/)[0].trim();
        put('agent', field(name, name, head, head.start + head.text.indexOf(name), 0.75, 'sentence'));
      } else if (context.from) {
        const from = context.from.replace(/<.*>/, '').replace(/"/g, '').trim();
        if (from) fields.agent = { value: from, raw: from, line: 0, start: 0, end: 0, confidence: 0.7, how: 'sentence' };
      }
    }
  }

  // 3. Figures only stated in sentences.
  const sentence = (name: NoticeField, pattern: RegExp, pick: (m: RegExpExecArray) => { value: string | number; raw: string; offset: number } | null, confidence = 0.8) => {
    if (fields[name]) return;
    const match = pattern.exec(text);
    if (!match) return;
    const got = pick(match);
    if (!got) return;
    const index = match.index + got.offset;
    const line = lines.find((row) => row.start <= index && index <= row.start + row.text.length) || lines[0];
    put(name, field(got.value, got.raw, line, index, confidence, 'sentence'));
  };
  const firstAmount = (m: RegExpExecArray, group = 0) => {
    const found = findAmounts(m[group]).find((row) => Math.abs(row.amount) >= 1);
    return found ? { value: found.amount, raw: m[group].slice(found.index, found.index + found.length), offset: m[0].indexOf(m[group]) + found.index } : null;
  };
  const firstDate = (m: RegExpExecArray, group = 0) => {
    const found = findDates(m[group])[0];
    return found ? { value: found.day, raw: m[group].slice(found.index, found.index + found.length), offset: m[0].indexOf(m[group]) + found.index } : null;
  };
  sentence('amount', /(?:in the (?:total |aggregate )?amount of|(?:re)?payment of|prepay(?:ment of)?|repay)\s+([^.;\n]*?\d[\d,]*\.\d{2}[^.;\n]{0,10})/i, (m) => firstAmount(m, 1));
  sentence('effectiveDate', /(?:on|effective(?: as of)?|as of)\s+((?:\d{1,2}[- ]\w+[-, ]+\d{4})|(?:[A-Z][a-z]+\.? \d{1,2},? \d{4})|(?:\d{4}-\d{2}-\d{2})|(?:\d{1,2}\/\d{1,2}\/\d{4}))\s*(?:\(the effective date\))?[^.\n]{0,40}?(?:borrower|will|is|the)/i, (m) => firstDate(m, 1));
  sentence('outstandingBefore', /principal outstanding of\s+([^;\n]{0,40})/i, (m) => firstAmount(m, 1));
  sentence('installmentDate', /install?ment (?:scheduled for|due(?: on)?)\s+([^.\n]+)/i, (m) => firstDate(m, 1));
  sentence('periodStart', /interest period commencing\s+([^.\n]+)/i, (m) => firstDate(m, 1), 0.85);
  sentence('agentReference', /\b(?:our )?ref(?:erence)?\.?:?\s+([A-Z0-9][A-Z0-9-]{4,})/i, (m) => ({ value: m[1], raw: m[1], offset: m[0].indexOf(m[1]) }), 0.8);
  if (!fields.borrower) {
    sentence('borrower', /\b(?:among|between)\s+([A-Z][A-Za-z0-9&.,' -]{2,80}?),?\s+as Borrower/, (m) => ({ value: m[1].trim(), raw: m[1], offset: m[0].indexOf(m[1]) }), 0.8);
  }
  if (!fields.borrower || !fields.facility) {
    // "Re: Kestrel Aerospace Corp. - Senior Secured Term Loan (Agent ref. ...)" in a sentence-style subject line.
    const re = /\bRe:?\s+([^\n]+?)\s+[-–—]\s+([^\n(]+?)\s*(?:\(|$)/m.exec(whole);
    if (re) {
      const index = Math.max(0, text.indexOf(re[1]));
      const line = lines.find((row) => row.start <= index && index <= row.start + row.text.length) || lines[0];
      if (!fields.borrower) put('borrower', field(re[1].trim(), re[1], line, index, 0.75, 'sentence'));
      if (!fields.facility) put('facility', field(re[2].trim(), re[2], line, Math.max(0, text.indexOf(re[2])), 0.75, 'sentence'));
    }
  }
  if (!fields.facility && context.subject) {
    const tail = context.subject.split(/\s+[-–—]\s+/).pop();
    if (tail && /loan|facility|revolv|tranche|note/i.test(tail)) fields.facility = { value: tail.trim(), raw: tail, line: 0, start: 0, end: 0, confidence: 0.7, how: 'sentence' };
  }
  if (!fields.borrower && context.subject) {
    const parts = context.subject.split(/\s+[-–—]\s+/);
    if (parts.length >= 3) fields.borrower = { value: parts[1].trim(), raw: parts[1], line: 0, start: 0, end: 0, confidence: 0.7, how: 'sentence' };
  }

  // 4. Restructuring tranches: a table of names with amounts, margins and maturities.
  const tranches: ReadTranche[] = [];
  for (const line of lines) {
    const text = line.text;
    if (!/(term loan|tranche|note|revolv|out\b)/i.test(text) || /^\s*(total|tranche\b)/i.test(text)) continue;
    const amounts = findAmounts(text).filter((row) => row.amount >= 1000);
    if (!amounts.length) continue;
    const name = text.slice(0, amounts[0].index).replace(/(USD|EUR|GBP|\$)\s*$/i, '').replace(/[\t|]+/g, ' ').trim();
    if (!name || name.length > 60 || /outstanding|repayment|balance|prior|after/i.test(name)) continue;
    const rest = text.slice(amounts[0].index + amounts[0].length);
    const spread = /(?:sofr|s|libor|base rate|benchmark)?\s*\+\s*(\d+(?:\.\d+)?)\s?(%|bps|bp)?/i.exec(rest);
    const maturity = findDates(rest)[0];
    tranches.push({
      name, amount: amounts[0].amount,
      spreadBps: spread ? (spread[2] && /^b/i.test(spread[2]) ? Math.round(Number(spread[1])) : Math.round(Number(spread[1]) * 100)) : null,
      maturity: maturity?.day || null, line: line.number, start: line.start, end: line.start + text.length,
    });
  }

  // 5. What follows from the others.
  if (!fields.currency) {
    const currency = findAmounts(text).find((row) => row.currency)?.currency;
    if (currency) fields.currency = { value: currency, raw: currency, line: 0, start: 0, end: 0, confidence: 0.8, how: 'worked out' };
  }
  if (fields.benchmark && typeof fields.benchmark.value === 'string') {
    const code = benchmarkCode(fields.benchmark.value);
    if (code) fields.benchmark = { ...fields.benchmark, value: code };
  } else if (!fields.benchmark) {
    const found = /\b(term sofr\s?\d{1,2}\s?m|compounded sofr|daily simple sofr|term sofr|sofr|euribor|sonia|prime)\b/i.exec(text);
    if (found) {
      const index = found.index;
      const line = lines.find((row) => row.start <= index && index <= row.start + row.text.length) || lines[0];
      const code = benchmarkCode(found[1]);
      if (code) put('benchmark', field(code, found[1], line, index, 0.7, 'sentence'));
    }
  }
  if (fields.periodStart && !fields.effectiveDate && fields.periodStart.how === 'label') fields.effectiveDate = { ...fields.periodStart, confidence: 0.8, how: 'worked out' };
  if (fields.amount && fields.outstandingBefore && !fields.outstandingAfter && typeof fields.amount.value === 'number' && typeof fields.outstandingBefore.value === 'number') {
    fields.outstandingAfter = { ...fields.outstandingBefore, value: Math.round((fields.outstandingBefore.value - fields.amount.value) * 100) / 100, confidence: 0.7, how: 'worked out' };
  }

  // 6. The kind: the best scored, the title counting double.
  const title = `${context.subject || ''}\n${lines.slice(0, 6).map((row) => row.text).join('\n')}`;
  const scores = (Object.keys(KIND_WORDS) as Array<Exclude<NoticeKind, 'OTHER'>>).map((kind) => {
    const words: string[] = [];
    let score = 0;
    for (const [pattern, weight] of KIND_WORDS[kind]) {
      const inBody = pattern.exec(whole);
      if (!inBody) continue;
      words.push(inBody[0]);
      score += weight * (pattern.test(title) ? 2 : 1);
    }
    return { kind, score, words };
  }).sort((a, b) => b.score - a.score);
  // A prepayment notice also says repayment; a revised paydown also says amendment. The title decides close calls.
  let best = scores[0];
  if (best.score === 0) best = { kind: 'OTHER' as never, score: 0, words: [] };
  const second = scores[1];
  const kind: NoticeKind = best.score > 0 ? best.kind : 'OTHER';
  const kindConfidence = best.score === 0 ? 0 : Math.min(0.98, Math.round((0.5 + 0.5 * (best.score - (second?.score || 0)) / best.score) * 100) / 100);
  const alsoMentions = scores.filter((row) => row.kind !== kind && row.score >= 3).map((row) => row.kind as NoticeKind);

  // 7. A revision, and payment instructions.
  const revised = /\b(revised|corrected|amended and restated|replaces (our|the) (notice|earlier)|supersedes)\b/i.exec(title + '\n' + text.slice(0, 600));
  const refersTo = revised ? /\b(?:replaces|supersedes)\b[^.\n]*?\b(?:notice\s+)?([A-Z]{2,}[A-Z0-9-]{4,})/i.exec(text) : null;
  const wire = /\b(ABA|routing (no|number)|SWIFT|BIC|IBAN|account (no\.?|number)|wire instructions|bank details)\b[^\n]{0,120}/i.exec(text);

  return {
    kind, kindConfidence, kindWords: best.words, alsoMentions, fields, tranches,
    revises: { yes: Boolean(revised), reference: refersTo ? refersTo[1] : null },
    paymentInstructions: wire ? wire[0].trim() : null,
    readerVersion: READER_VERSION,
  };
}

/** A field's value as a number, or null. */
export const numberField = (reading: Pick<NoticeReading, 'fields'>, name: NoticeField): number | null => {
  const value = reading.fields[name]?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};
/** A field's value as text, or null. */
export const textField = (reading: Pick<NoticeReading, 'fields'>, name: NoticeField): string | null => {
  const value = reading.fields[name]?.value;
  return value === undefined || value === null || value === '' ? null : String(value);
};

/**
 * A reading with a person's corrections laid over it: each corrected field is kept with how = 'label',
 * full confidence and no place in the text. The reading itself is never changed, so what the agent
 * said and what a person changed stay apart.
 */
export function corrected(reading: NoticeReading, corrections: Partial<Record<NoticeField, string | number | null>> | null | undefined): NoticeReading {
  if (!corrections || !Object.keys(corrections).length) return reading;
  const fields = { ...reading.fields };
  for (const [name, value] of Object.entries(corrections) as Array<[NoticeField, string | number | null]>) {
    if (!(NOTICE_FIELDS as readonly string[]).includes(name)) continue;
    if (value === null || value === '') { delete fields[name]; continue; }
    const type = FIELD_TYPES[name];
    const held = type === 'text' || type === 'date' ? String(value) : Number(value);
    if (typeof held === 'number' && !Number.isFinite(held)) continue;
    fields[name] = { value: held, raw: String(value), line: 0, start: 0, end: 0, confidence: 1, how: 'label' };
  }
  return { ...reading, fields };
}
