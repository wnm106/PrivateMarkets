/**
 * Which facility an agent notice is about (docs/AGENT_NOTICES.md, "Match the facility"). Pure: the
 * candidates are the facilities our books hold (notice-store.ts reads them), so a notice is only ever
 * matched to something we hold.
 *
 * In order of strength:
 *   1. An identifier the notice states and the facility carries: CUSIP, ISIN or LoanX ID. Sure.
 *   2. A match a person made before: an earlier notice from the same agent naming the same borrower
 *      and facility words, whose facility a person confirmed. Sure.
 *   3. The borrower's name against the facility's issuer and name, and the facility words (term loan,
 *      second lien, B note) against the facility's name. Sure only when the best is clearly ahead of
 *      the next; otherwise a person picks from the candidates. The agent counts through 2: a facility
 *      carries no agent of its own yet.
 */

export interface FacilityCandidate {
  securityId: string;
  code: string;
  name: string;
  issuerName: string | null;
  cusip: string | null;
  isin: string | null;
  loanxId: string | null;
  /** Books holding it, for the picker. */
  books: number;
}

/** A confirmed earlier match: the words a notice named, and the facility a person said they meant. */
export interface LearnedMatch { agent: string | null; borrower: string | null; facility: string | null; securityId: string; noticeId: string }

export type MatchMethod = 'CUSIP' | 'ISIN' | 'LOANX_ID' | 'LEARNED' | 'NAME' | 'PERSON' | 'NONE';
export const MATCH_METHOD_LABELS: Record<MatchMethod, string> = {
  CUSIP: 'CUSIP on file', ISIN: 'ISIN on file', LOANX_ID: 'LoanX ID on file', LEARNED: 'Matched by a person before',
  NAME: 'Borrower and facility name', PERSON: 'Picked by a person', NONE: 'Not matched',
};

export interface ScoredCandidate { securityId: string; name: string; code: string; issuerName: string | null; score: number; borrower: number; facility: number; agent: number; why: string }

export interface NoticeMatch {
  securityId: string | null;
  method: MatchMethod;
  /** 0 to 1. */
  score: number;
  /** Sure enough to go ahead without a person picking. */
  sure: boolean;
  /** The best few, for a person to pick from. */
  candidates: ScoredCandidate[];
  why: string;
  /** An identifier the notice states that no facility carries: worth keeping on the facility once confirmed. */
  unknownIdentifiers: Array<{ kind: 'CUSIP' | 'ISIN' | 'LOANX_ID'; value: string }>;
}

export const SURE_SCORE = 0.8;
export const SURE_MARGIN = 0.15;

const LEGAL = new Set(['inc', 'incorporated', 'llc', 'l.l.c', 'corp', 'corporation', 'co', 'company', 'ltd', 'limited', 'lp', 'l.p', 'plc', 'the', 'sa', 'ag', 'gmbh', 'bv', 'nv']);
const FACILITY_WORDS = new Set(['term', 'loan', 'loans', 'tl', 'tlb', 'tla', 'revolver', 'revolving', 'rcf', 'delayed', 'draw', 'ddtl', 'unitranche', 'first', 'second', '1st', '2nd', 'lien', 'senior', 'secured', 'note', 'notes', 'a', 'b', 'c', 'facility', 'tranche', 'incremental', 'out', 'mezzanine', 'subordinated', 'credit']);

const tokens = (value: string | null | undefined) =>
  (value || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);

/** The words of a name that say who, not what kind of loan or what legal form. */
export const nameWords = (value: string | null | undefined) => tokens(value).filter((word) => !LEGAL.has(word) && !FACILITY_WORDS.has(word));
/** The words of a name that say what kind of loan. */
export const facilityWords = (value: string | null | undefined) => tokens(value).filter((word) => FACILITY_WORDS.has(word) && !['facility', 'credit'].includes(word));

const dice = (a: readonly string[], b: readonly string[]) => {
  if (!a.length || !b.length) return 0;
  const left = new Set(a);
  const right = new Set(b);
  let both = 0;
  for (const word of left) if (right.has(word)) both += 1;
  return (2 * both) / (left.size + right.size);
};

/** How well a notice's borrower names a facility's issuer or the facility: the issuer's whole name inside the borrower's counts nearly full. */
export function borrowerScore(borrower: string | null, candidate: Pick<FacilityCandidate, 'issuerName' | 'name'>): number {
  const said = nameWords(borrower);
  if (!said.length) return 0;
  let best = 0;
  for (const name of [candidate.issuerName, candidate.name]) {
    const words = nameWords(name);
    if (!words.length) continue;
    const score = dice(said, words);
    const contained = words.every((word) => said.includes(word)) || said.every((word) => words.includes(word));
    best = Math.max(best, score, contained ? 0.95 : 0);
  }
  return Math.round(best * 1000) / 1000;
}

/** How well the notice's facility words fit the facility's name. Neutral (0.5) when either names none. */
export function facilityScore(facility: string | null, candidate: Pick<FacilityCandidate, 'name'>): number {
  const said = facilityWords(facility);
  const has = facilityWords(candidate.name);
  if (!said.length || !has.length) return 0.5;
  return Math.round(dice(said, has) * 1000) / 1000;
}

const cleanId = (value: string | null | undefined) => (value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameWords = (a: string | null | undefined, b: string | null | undefined) => tokens(a).join(' ') === tokens(b).join(' ');

/** Match a notice's stated names and identifiers to the facilities we hold. */
export function matchFacility(
  said: { agent: string | null; borrower: string | null; facility: string | null; cusip: string | null; isin: string | null; loanxId: string | null },
  candidates: readonly FacilityCandidate[],
  learned: readonly LearnedMatch[] = [],
): NoticeMatch {
  const unknownIdentifiers: NoticeMatch['unknownIdentifiers'] = [];
  const scored = (candidate: FacilityCandidate, why: string, score: number): ScoredCandidate => ({
    securityId: candidate.securityId, name: candidate.name, code: candidate.code, issuerName: candidate.issuerName,
    score, borrower: borrowerScore(said.borrower, candidate), facility: facilityScore(said.facility, candidate), agent: 0.5, why,
  });

  // 1. Identifiers.
  for (const [kind, value, of] of [
    ['CUSIP', said.cusip, (row: FacilityCandidate) => row.cusip],
    ['ISIN', said.isin, (row: FacilityCandidate) => row.isin],
    ['LOANX_ID', said.loanxId, (row: FacilityCandidate) => row.loanxId],
  ] as const) {
    const wanted = cleanId(value);
    if (!wanted) continue;
    const hits = candidates.filter((row) => cleanId(of(row)) === wanted);
    if (hits.length === 1) {
      return { securityId: hits[0].securityId, method: kind, score: 1, sure: true, candidates: [scored(hits[0], `${MATCH_METHOD_LABELS[kind]}: ${value}`, 1)], why: `The notice's ${kind === 'LOANX_ID' ? 'LoanX ID' : kind} ${value} is on ${hits[0].name}.`, unknownIdentifiers };
    }
    if (!hits.length) unknownIdentifiers.push({ kind, value: String(value) });
  }

  // 2. A person's earlier match of the same words.
  const remembered = learned.find((row) => sameWords(row.borrower, said.borrower) && sameWords(row.facility, said.facility) && (!row.agent || !said.agent || sameWords(row.agent, said.agent)));
  const rememberedCandidate = remembered ? candidates.find((row) => row.securityId === remembered.securityId) : null;
  if (remembered && rememberedCandidate) {
    return {
      securityId: rememberedCandidate.securityId, method: 'LEARNED', score: 0.97, sure: true,
      candidates: [scored(rememberedCandidate, 'A person matched these words to this facility on an earlier notice', 0.97)],
      why: `An earlier notice naming "${said.borrower || ''}${said.facility ? `, ${said.facility}` : ''}" was matched to ${rememberedCandidate.name} by a person.`, unknownIdentifiers,
    };
  }

  // 3. Names.
  const ranked = candidates.map((candidate) => {
    const borrower = borrowerScore(said.borrower, candidate);
    const facility = facilityScore(said.facility, candidate);
    // The agent's tenth is neutral until a facility carries its agent.
    const agent = 0.5;
    const score = Math.round((0.75 * borrower + 0.15 * facility + 0.1 * agent) * 1000) / 1000;
    return { securityId: candidate.securityId, name: candidate.name, code: candidate.code, issuerName: candidate.issuerName, score, borrower, facility, agent, why: `Borrower ${Math.round(borrower * 100)}%, facility words ${Math.round(facility * 100)}%` };
  }).filter((row) => row.borrower > 0).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const best = ranked[0];
  const next = ranked[1];
  if (!best) return { securityId: null, method: 'NONE', score: 0, sure: false, candidates: [], why: said.borrower ? `No facility we hold names a borrower like "${said.borrower}".` : 'The notice names no borrower or identifier to match.', unknownIdentifiers };
  const margin = best.score - (next?.score || 0);
  const sure = best.score >= SURE_SCORE && margin >= SURE_MARGIN;
  return {
    securityId: sure ? best.securityId : null, method: sure ? 'NAME' : 'NONE', score: best.score, sure, candidates: ranked.slice(0, 5),
    why: sure
      ? `${best.name} fits the borrower and facility named (${Math.round(best.score * 100)}%), well ahead of the next.`
      : next && margin < SURE_MARGIN
        ? `${best.name} (${Math.round(best.score * 100)}%) and ${next.name} (${Math.round(next.score * 100)}%) fit about as well: pick the facility.`
        : `The best fit, ${best.name}, is only ${Math.round(best.score * 100)}%: pick the facility.`,
    unknownIdentifiers,
  };
}
