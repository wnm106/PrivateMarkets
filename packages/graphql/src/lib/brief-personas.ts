/**
 * Who a morning brief is written for.
 *
 * A persona decides what the analyst looks for, which kinds of record it scans
 * for change, how far back it looks, and how it organizes the topics. The same
 * book reads differently to a portfolio manager (what did we buy, sell and
 * learn about our companies), to investor relations (who committed, what was
 * called and paid), to risk (what breached or moved toward a limit) and to
 * fund operations (what is blocking the close).
 *
 * How a person gets one, first that applies:
 *   1. the persona they chose on the Assistant page
 *   2. the default set for one of their roles in this client (ops.brief_persona_defaults)
 *   3. the client's default (the same table, with no role)
 *   4. EXECUTIVE
 *
 * These are the personas the platform ships. A client adds its own, replaces
 * one, or hides one with rows in ops.brief_personas; brief-config.ts reads
 * those over this set.
 *
 * Kinds of record are named by domain code, the platform's entity types. No
 * client, rule or record is named here.
 */

import type { FocusDefault } from './brief-focus';

export type BriefPersonaCode = 'EXECUTIVE' | 'PORTFOLIO_MANAGER' | 'INVESTOR_RELATIONS' | 'RISK' | 'OPERATIONS';

export interface BriefTheme {
  /** The card's kind label, e.g. "New investments". */
  label: string;
  /** The kinds of record whose activity in the window this theme must look at. */
  domains: string[];
  /** What the analyst looks for and how it judges it. */
  ask: string;
}

export interface BriefPersona {
  /** A shipped code (BriefPersonaCode) or one a client added (brief-config.ts). */
  code: string;
  name: string;
  /** Who it is for, in a phrase. */
  audience: string;
  description: string;
  /** How far back "what changed" looks, by default. */
  windowDays: number;
  /** The kinds of record scanned for what was recorded in the window. */
  domains: string[];
  /** The themes the brief is organized around, most important first. */
  themes: BriefTheme[];
  /** How the analyst should sound to this reader. */
  voice: string;
  /** The focus areas on by default (brief-focus.ts), and which are always a card. */
  focus: FocusDefault[];
}

const FINANCIALS_ASK =
  'New borrower or portfolio company financials on record (statement periods, financial periods). For each company that reported, compare the new quarter with the prior quarter and the same quarter a year earlier: revenue, EBITDA and margin, net leverage, interest coverage, liquidity, and covenant headroom. Use get_borrower_financials, and compare_asof for record values. Call out the direction and size of each move, and any covenant within 10% of its level.';

export const BRIEF_PERSONAS: Record<BriefPersonaCode, BriefPersona> = {
  EXECUTIVE: {
    code: 'EXECUTIVE',
    name: 'Executive overview',
    audience: 'a principal or CIO who wants the whole picture in two minutes',
    description: 'The few things across investments, investors, risk and operations that a principal should know today.',
    windowDays: 7,
    domains: ['POSITION', 'DEAL', 'STATEMENT_PERIOD', 'FINANCIAL_PERIOD', 'CASH_FLOW', 'INVESTOR', 'INVESTOR_COMMITMENT', 'CAPITAL_ACTIVITY', 'FUND_CLOSE', 'NAV_STATEMENT', 'FUND', 'IC_APPROVAL'],
    themes: [
      { label: 'Portfolio activity', domains: ['POSITION', 'DEAL', 'CASH_FLOW'], ask: 'New investments and realizations in the window: new positions or funded deals (name, fund, size, pricing), repayments, sales and exits (proceeds, gain or loss, MOIC or IRR where on file).' },
      { label: 'Portfolio performance', domains: ['STATEMENT_PERIOD', 'FINANCIAL_PERIOD'], ask: `${FINANCIALS_ASK} Only the companies whose numbers moved materially.` },
      { label: 'Investor activity', domains: ['INVESTOR', 'INVESTOR_COMMITMENT', 'CAPITAL_ACTIVITY', 'FUND_CLOSE'], ask: 'Investor closes and new commitments (investor, fund, amount, close), capital calls and distributions in the window.' },
      { label: 'Fund performance', domains: ['FUND', 'NAV_STATEMENT'], ask: 'NAV, net IRR, TVPI and DPI of the followed funds against the prior quarter.' },
      { label: 'Risks and blockers', domains: [], ask: 'Breaches, NAV breaks and close blockers, one line each, only what a principal must know.' },
    ],
    voice: 'Lead with the two or three things that matter most across the book. Keep each card short; the detail is for drilling in.',
    focus: [{ area: 'RETURNS', pinned: true }, { area: 'DEPLOYMENT' }, { area: 'INVESTORS' }, { area: 'CONCENTRATION' }, { area: 'CLOSE' }],
  },
  PORTFOLIO_MANAGER: {
    code: 'PORTFOLIO_MANAGER',
    name: 'Portfolio manager',
    audience: 'a portfolio manager or investment committee member tracking deployment, realizations and company performance',
    description: 'New investments, realizations, new company financials quarter over quarter and year over year, marks and fund returns.',
    windowDays: 7,
    domains: ['POSITION', 'DEAL', 'DEAL_TRANCHE', 'SECURITY', 'ISSUER', 'STATEMENT_PERIOD', 'FINANCIAL_PERIOD', 'CASH_FLOW', 'PRICE', 'IC_APPROVAL', 'DEAL_COVENANT', 'FUND'],
    themes: [
      { label: 'New investments', domains: ['POSITION', 'SECURITY', 'ISSUER', 'DEAL', 'DEAL_TRANCHE'], ask: 'Positions, securities and deals first recorded or funded in the window: company, fund, instrument, commitment and funded amount, spread or coupon, OID, leverage at entry. Group by fund. Say how much was deployed.' },
      { label: 'Realizations', domains: ['CASH_FLOW', 'POSITION'], ask: 'Repayments, sales, exits and paydowns in the window (cash flows, closed positions): proceeds, realized gain or loss, MOIC and IRR on file. Say what it does to fund DPI.' },
      { label: 'Company financials', domains: ['STATEMENT_PERIOD', 'FINANCIAL_PERIOD', 'DEAL_COVENANT'], ask: FINANCIALS_ASK },
      { label: 'Marks and valuations', domains: ['PRICE', 'POSITION'], ask: 'Price or mark changes in the window larger than one point, and the positions they hit, with the NAV effect.' },
      { label: 'Pipeline', domains: ['DEAL', 'IC_APPROVAL'], ask: 'Deals that moved stage, IC approvals, and new deals added in the window.' },
      { label: 'Fund returns', domains: ['FUND'], ask: 'For the followed funds: NAV, net IRR, TVPI, DPI and deployment against the prior quarter.' },
    ],
    voice: 'Write like a buy-side credit analyst: deployment, returns, credit trend. Quantify each move and say whether it helps or hurts the thesis.',
    focus: [{ area: 'RETURNS', pinned: true }, { area: 'DEPLOYMENT', pinned: true }, { area: 'CREDIT', pinned: true }, { area: 'CONCENTRATION' }, { area: 'CLO_DRIFT' }],
  },
  INVESTOR_RELATIONS: {
    code: 'INVESTOR_RELATIONS',
    name: 'Investor relations',
    audience: 'an investor relations or capital formation lead',
    description: 'Investor closes, new commitments, calls and distributions, capital accounts and what is due to LPs.',
    windowDays: 7,
    domains: ['INVESTOR', 'INVESTOR_COMMITMENT', 'CAPITAL_ACTIVITY', 'CAPITAL_ACCOUNT', 'CAPITAL_PLAN', 'FUND_CLOSE', 'NAV_STATEMENT', 'REPORTING_OBLIGATION', 'FUND'],
    themes: [
      { label: 'Closes and commitments', domains: ['INVESTOR', 'INVESTOR_COMMITMENT', 'FUND_CLOSE'], ask: 'Investors and commitments first recorded in the window: investor, fund, amount, which close, and the fund size raised to date against target.' },
      { label: 'Capital calls and distributions', domains: ['CAPITAL_ACTIVITY', 'CAPITAL_PLAN'], ask: 'Calls and distributions in the window and due soon: fund, amount, percent of commitments, due date, anything unpaid.' },
      { label: 'Capital accounts', domains: ['CAPITAL_ACCOUNT'], ask: 'Capital account balances that changed in the window and the largest investor positions; anything that does not tie.' },
      { label: 'Fund performance for LPs', domains: ['FUND', 'NAV_STATEMENT'], ask: 'NAV, net IRR, TVPI and DPI by fund, as investors will see them, against the prior quarter.' },
      { label: 'Reporting due', domains: ['REPORTING_OBLIGATION'], ask: 'Investor statements, NAV packs and reporting obligations due in the next two weeks, and their status.' },
    ],
    voice: 'Write for someone who talks to LPs: amounts, dates, who. Flag anything an investor would ask about.',
    focus: [{ area: 'INVESTORS', pinned: true }, { area: 'RETURNS' }, { area: 'LIQUIDITY' }],
  },
  RISK: {
    code: 'RISK',
    name: 'Risk and compliance',
    audience: 'a risk, compliance or portfolio monitoring lead',
    description: 'New and cured breaches, headroom to limits, covenant tests on new financials and credits on the watchlist.',
    windowDays: 1,
    domains: ['DEAL_COVENANT', 'COVENANT_COMPONENT', 'STATEMENT_PERIOD', 'FINANCIAL_PERIOD', 'POSITION', 'CLO_NOTE_CLASS', 'CLO_ACCOUNT', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_EQUIPMENT_LEASE', 'PRICE'],
    themes: [
      { label: 'Breaches', domains: [], ask: 'Compliance breaches that are new, worse, or cured since the last brief: rule, fund, level against the soft and hard limits, and the cure path.' },
      { label: 'Headroom', domains: [], ask: 'Limits within 10% of a soft or hard level, for concentration, sector, leverage and CLO coverage tests.' },
      { label: 'Covenants and credit', domains: ['STATEMENT_PERIOD', 'FINANCIAL_PERIOD', 'DEAL_COVENANT', 'COVENANT_COMPONENT'], ask: `${FINANCIALS_ASK} Lead with covenant tests and credits trending toward default.` },
      { label: 'Collateral', domains: ['COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_EQUIPMENT_LEASE', 'CLO_ACCOUNT'], ask: 'Borrowing base and collateral changes in the window and their effect on availability.' },
    ],
    voice: 'Write like a risk officer: levels, limits, headroom, direction. Separate what is a breach today from what is trending toward one.',
    focus: [{ area: 'CONCENTRATION', pinned: true }, { area: 'CREDIT', pinned: true }, { area: 'LIQUIDITY' }, { area: 'CLO_DRIFT' }],
  },
  OPERATIONS: {
    code: 'OPERATIONS',
    name: 'Fund operations',
    audience: 'a fund controller or operations lead running the close',
    description: 'Close status, reconciliation breaks, administrator packs, files that failed or are waiting, and data quality.',
    windowDays: 1,
    domains: ['NAV_STATEMENT', 'FUND_CLOSE', 'BANK_TRANSACTION', 'CASH_MATCH', 'POSITION_ROLL', 'REC_EVIDENCE'],
    themes: [
      { label: 'Close', domains: ['NAV_STATEMENT', 'FUND_CLOSE'], ask: 'Where each fund close stands against its certification target, what blocks it, and the inputs missing.' },
      { label: 'Breaks', domains: ['BANK_TRANSACTION', 'CASH_MATCH', 'POSITION_ROLL', 'REC_EVIDENCE'], ask: 'NAV, position and cash reconciliation breaks: size, cause and owner.' },
      { label: 'Data operations', domains: [], ask: 'Files that failed, are late, or wait for review; data quality exceptions.' },
    ],
    voice: 'Write like a fund controller: what is blocked, by what, and who has to act.',
    focus: [{ area: 'CLOSE', pinned: true }, { area: 'LIQUIDITY' }],
  },
};

export const BRIEF_PERSONA_CODES = Object.keys(BRIEF_PERSONAS) as BriefPersonaCode[];
export const DEFAULT_BRIEF_PERSONA: BriefPersonaCode = 'EXECUTIVE';
export const BRIEF_WINDOWS = [1, 7, 30] as const;

export function briefPersona(code: unknown): BriefPersona {
  return typeof code === 'string' && code in BRIEF_PERSONAS ? BRIEF_PERSONAS[code as BriefPersonaCode] : BRIEF_PERSONAS[DEFAULT_BRIEF_PERSONA];
}

export function briefWindow(days: unknown, persona: BriefPersona): number {
  const value = Number(days);
  return (BRIEF_WINDOWS as readonly number[]).includes(value) ? value : persona.windowDays;
}

/** The label every persona uses for files, feeds and data quality. Last, unless it is the persona's own theme. */
export const DATA_OPERATIONS = 'Data operations';

/**
 * Cards in the order the reader wants them: the focus areas (or themes) in the
 * order given, then followed records, then data operations. The model's order
 * breaks ties.
 */
export function orderTopics<T extends { kind: string }>(topics: T[], order: BriefPersona | string[]): T[] {
  const themes = (Array.isArray(order) ? order : order.themes.map((theme) => theme.label)).map((label) => label.toLowerCase());
  const rank = (topic: T) => {
    const kind = topic.kind.trim().toLowerCase();
    const theme = themes.indexOf(kind);
    if (theme >= 0) return theme;
    return kind === DATA_OPERATIONS.toLowerCase() ? 2000 : 1000;
  };
  return topics.map((topic, index) => ({ topic, index })).sort((a, b) => rank(a.topic) - rank(b.topic) || a.index - b.index).map((entry) => entry.topic);
}

/** The themes (or focus areas) the window's activity obliges the analyst to check, with the kinds of record that triggered each. */
export function themesToCheck(persona: BriefPersona | Array<{ label: string; domains: string[] }>, active: string[]): Array<{ label: string; domains: string[] }> {
  const seen = new Set(active);
  const themes = Array.isArray(persona) ? persona : persona.themes;
  return themes
    .map((theme) => ({ label: theme.label, domains: theme.domains.filter((domain) => seen.has(domain)) }))
    .filter((theme) => theme.domains.length > 0);
}

export function windowLabel(days: number): string {
  return days === 1 ? 'since yesterday' : days === 7 ? 'past week' : `past ${days} days`;
}
