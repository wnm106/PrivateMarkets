/**
 * Market conventions of the rate indexes: which calendar an index publishes on, the day basis its daily
 * rate compounds on, and whether it is an overnight rate or a term rate of a tenor. These are facts of
 * each published index (as its administrator sets them), not choices of a client: a contract chooses
 * the index, the lookback and the method, and these say how that index behaves.
 */

import type { CalendarCode } from './calendars';

export interface IndexConvention {
  /** The index family, such as SOFR. */
  family: string;
  calendar: CalendarCode;
  /** Days in the year the published rate is quoted on: 360 or 365. */
  basis: 360 | 365;
  /** An overnight rate compounded or averaged over the period, rather than a term rate set for it. */
  overnight: boolean;
  /** The tenor of a term rate, such as 3M; ON for an overnight rate; null when the code names none. */
  tenor: string | null;
}

const FAMILIES: Record<string, { calendar: CalendarCode; basis: 360 | 365; overnight: boolean }> = {
  SOFR: { calendar: 'US_GOVT', basis: 360, overnight: true },
  SONIA: { calendar: 'UK', basis: 365, overnight: true },
  ESTR: { calendar: 'TARGET', basis: 360, overnight: true },
  EURIBOR: { calendar: 'TARGET', basis: 360, overnight: false },
  SARON: { calendar: 'WEEKENDS', basis: 360, overnight: true },
  TONA: { calendar: 'WEEKENDS', basis: 365, overnight: true },
  TONAR: { calendar: 'WEEKENDS', basis: 365, overnight: true },
  TORF: { calendar: 'WEEKENDS', basis: 365, overnight: false },
  CORRA: { calendar: 'WEEKENDS', basis: 365, overnight: true },
  AONIA: { calendar: 'WEEKENDS', basis: 365, overnight: true },
  BBSW: { calendar: 'WEEKENDS', basis: 365, overnight: false },
  BKBM: { calendar: 'WEEKENDS', basis: 365, overnight: false },
  PRIME: { calendar: 'US_GOVT', basis: 360, overnight: false },
};

/** The names of the indexes, as the CONTRACT_INDEX list (20261103153000) gives them, for text a person reads. */
const INDEX_LABELS: Record<string, string> = {
  TERM_SOFR_1M: 'Term SOFR 1 month',
  TERM_SOFR_3M: 'Term SOFR 3 month',
  TERM_SOFR_6M: 'Term SOFR 6 month',
  TERM_SOFR_12M: 'Term SOFR 12 month',
  SOFR_COMPOUNDED: 'Compounded SOFR',
  SOFR_AVERAGE: 'Simple average SOFR',
  PRIME: 'Prime',
  BASE_RATE: 'Alternate base rate',
  FED_FUNDS: 'Fed funds effective',
  AMERIBOR: 'AMERIBOR',
  EURIBOR_1M: 'EURIBOR 1 month',
  EURIBOR_3M: 'EURIBOR 3 month',
  EURIBOR_6M: 'EURIBOR 6 month',
  EURIBOR_12M: 'EURIBOR 12 month',
  ESTR: 'Euro short-term rate',
  SONIA: 'SONIA',
  TERM_SONIA_1M: 'Term SONIA 1 month',
  TERM_SONIA_3M: 'Term SONIA 3 month',
  TERM_SONIA_6M: 'Term SONIA 6 month',
  CORRA: 'CORRA',
  TERM_CORRA_1M: 'Term CORRA 1 month',
  TERM_CORRA_3M: 'Term CORRA 3 month',
  CDOR: 'CDOR (legacy)',
  BBSW_1M: 'BBSW 1 month',
  BBSW_3M: 'BBSW 3 month',
  BBSW_6M: 'BBSW 6 month',
  AONIA: 'AONIA',
  TIBOR_3M: 'TIBOR 3 month',
  TONA: 'TONA',
  SARON: 'SARON',
  STIBOR_3M: 'STIBOR 3 month',
  SWESTR: 'SWESTR',
  NIBOR_3M: 'NIBOR 3 month',
  NOWA: 'NOWA',
  CIBOR_3M: 'CIBOR 3 month',
  SORA: 'SORA',
  HIBOR_3M: 'HIBOR 3 month',
  HONIA: 'HONIA',
  BKBM: 'BKBM',
  LIBOR_USD: 'USD LIBOR (legacy)',
  FIXED: 'Fixed (no index)',
  NONE: 'None',
};

/** An index code as a person reads it: Compounded SOFR for SOFR_COMPOUNDED; an unlisted code with its underscores as spaces. */
export function indexLabel(index: string | null | undefined): string {
  const code = String(index || '').trim();
  if (!code) return '';
  return INDEX_LABELS[code.toUpperCase()] || code.replace(/_/g, ' ');
}

/** A tenor written the one way: 3M, 1W, 1Y, or ON for overnight. */
export function normalTenor(raw: string | null | undefined): string | null {
  const text = String(raw || '').toUpperCase().replace(/\s+/g, '');
  if (!text) return null;
  if (['ON', 'O/N', 'OVERNIGHT', '1D', 'SN', 'T/N', 'TN'].includes(text)) return 'ON';
  const match = text.match(/^(\d+)(D|DAY|DAYS|W|WK|WEEK|WEEKS|M|MO|MONTH|MONTHS|Y|YR|YEAR|YEARS)$/);
  if (!match) return text;
  return `${Number(match[1])}${match[2][0]}`;
}

/** The family an index code belongs to, such as SOFR for TERM_SOFR_3M or SOFR_COMPOUNDED. */
export function indexFamily(index: string | null | undefined): string | null {
  if (!index) return null;
  // The euro short-term rate is often written with the euro sign.
  const code = index.toUpperCase().split(String.fromCharCode(0x20ac)).join('E').replace(/[^A-Z0-9_]/g, '');
  if (!code || code === 'FIXED' || code === 'NONE') return null;
  return code
    .replace(/^TERM_/, '')
    .replace(/_(COMPOUNDED|AVERAGE)$/, '')
    .replace(/_(OVERNIGHT|ON|\d+[DWMY])$/, '');
}

/**
 * How an index behaves. A code with TERM_ or a tenor is a term rate set for the period; a bare overnight
 * family (SOFR, SONIA) is compounded or averaged. An index not in the list reads its currency's
 * calendar on weekdays only, at 360 days, and is taken as a term rate.
 */
export function indexConvention(index: string | null | undefined): IndexConvention | null {
  const family = indexFamily(index);
  if (!family) return null;
  const code = String(index).toUpperCase();
  const known = FAMILIES[family] || { calendar: 'WEEKENDS' as const, basis: 360 as const, overnight: false };
  const tenorMatch = code.match(/_(\d+[DWMY])$/);
  const term = /^TERM_/.test(code) || Boolean(tenorMatch);
  const overnight = known.overnight && !term;
  return {
    family,
    calendar: known.calendar,
    basis: known.basis,
    overnight,
    tenor: tenorMatch ? normalTenor(tenorMatch[1]) : overnight ? 'ON' : null,
  };
}
