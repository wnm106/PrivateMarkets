/**
 * The reconciliation standard: what "done" means for one fund's close, and how
 * large a difference may be before it is material. docs/RECONCILIATION_STANDARD.md
 * says why each criterion is there.
 *
 * This reads the reconciliation the pages draw and the cash reconciliation; it
 * works nothing out again. The certification gate (certifyBlock in fund-rec.ts)
 * still decides whether a person may certify. The standard is stricter: it also
 * asks for every required input, every figure, cash tied to the cent, and a
 * person's look at what was accepted. Pure, so a workflow step and a test see
 * the same answer.
 */

import type { CashRec } from './cash-rec';
import { materialityThreshold, openBreak, type RecReview } from './fund-rec';

export { DEFAULT_MATERIALITY_BPS } from './fund-rec';

export interface Materiality {
  /** Basis points of reported NAV, the fund's own or the default. */
  bps: number;
  /** Whether the fund sets it, or the default applies. */
  fromFund: boolean;
  /** The larger of the tie tolerance and bps of reported NAV. Null when reported NAV is not on file. */
  threshold: number | null;
  /** Sum of the NAV effect, ignoring sign, of every item decided ACCEPT. */
  acceptedTotal: number;
  /** Items decided ACCEPT whose NAV effect is at or above the threshold. */
  acceptedAtOrAbove: Array<{ itemId: string; title: string; navEffect: number }>;
}

/** met: done. open: work is left. confirm: a person has to look before signing. unchecked: could not be read. */
export type CriterionStatus = 'met' | 'open' | 'confirm' | 'unchecked';

export interface StandardCriterion {
  key: string;
  label: string;
  status: CriterionStatus;
  detail: string;
}

export interface CloseStandard {
  /** Every criterion is met, or met apart from what a person has to confirm. */
  done: boolean;
  materiality: Materiality;
  criteria: StandardCriterion[];
}

const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

type StandardReview = Pick<
  RecReview,
  'navReported' | 'items' | 'readiness' | 'checks' | 'breaks' | 'missing' | 'roll' | 'queries' | 'certified' | 'materialityBps'
>;

export function materialityOf(review: Pick<RecReview, 'navReported' | 'items' | 'materialityBps'>): Materiality {
  const own = review.materialityBps;
  const { bps, fromFund, threshold } = materialityThreshold(review.navReported, own);
  const accepted = review.items.filter((item) => item.decision === 'ACCEPT');
  return {
    bps,
    fromFund,
    threshold,
    acceptedTotal: accepted.reduce((total, item) => total + Math.abs(item.effect || 0), 0),
    acceptedAtOrAbove: threshold == null ? [] : accepted
      .filter((item) => Math.abs(item.effect || 0) >= threshold)
      .map((item) => ({ itemId: item.id, title: item.title, navEffect: item.effect })),
  };
}

/** Where one fund's close stands against the standard. Cash null means the cash reconciliation could not be read. */
export function closeStandard(review: StandardReview, cash: CashRec | null | undefined): CloseStandard {
  const materiality = materialityOf(review);
  const criteria: StandardCriterion[] = [];
  const add = (key: string, label: string, status: CriterionStatus, detail: string) => criteria.push({ key, label, status, detail });

  const lacking = review.readiness.filter((item) => item.required && !item.ok);
  add('inputs', 'Every required input is on file', lacking.length ? 'open' : 'met',
    lacking.length ? `Missing: ${lacking.map((item) => `${item.label} (${item.detail})`).join('; ')}` : `All ${review.readiness.filter((item) => item.required).length} required inputs on file`);

  // A break a person explained, with a note on file, meets the criterion; one whose difference has moved since does not.
  const breaking = review.checks.filter(openBreak);
  const explained = review.checks.filter((check) => check.result === 'Break' && !openBreak(check));
  const explainedText = explained.length ? `; ${plural(explained.length, 'break')} explained: ${explained.map((check) => check.label).join('; ')}` : '';
  add('checks', 'Every tie-out check ties or is explained', breaking.length ? 'open' : 'met',
    breaking.length ? `${plural(breaking.length, 'check')} break: ${breaking.map((check) => check.label).join('; ')}${explainedText}` : `${plural(review.checks.length, 'check')}, none breaks unexplained${explainedText}`);

  const gaps = review.checks.filter((check) => check.result === 'Missing');
  add('figures', 'No check is missing a figure', gaps.length ? 'open' : 'met',
    gaps.length ? `${plural(gaps.length, 'check')} cannot be made: ${gaps.map((check) => check.label).join('; ')}` : 'Every check has both figures');

  add('roll', 'The position roll-forward ties', !review.roll.present ? 'open' : review.roll.tied ? 'met' : 'open',
    !review.roll.present ? 'No position roll-forward on file' : review.roll.tied ? 'Ties to the statements' : 'Does not tie to the statements');

  if (!cash) add('cash', 'Cash ties to the bank to the cent', 'unchecked', 'The cash reconciliation could not be read');
  else {
    const { summary } = cash;
    add('cash', 'Cash ties to the bank to the cent', summary.tied ? 'met' : 'open',
      summary.tied ? 'Ties' : `Out by ${money(summary.residual)}, with ${plural(summary.openFlowCount, 'cash flow')} and ${plural(summary.openTxnCount, 'bank transaction')} unmatched`);
  }

  const undecided = review.items.filter((item) => item.decision == null);
  add('decided', 'Every review item is decided', undecided.length ? 'open' : 'met',
    undecided.length ? `${plural(undecided.length, 'item')} undecided` : `${plural(review.items.length, 'item')}, all decided`);

  add('queries', 'Nothing is waiting on the administrator', review.queries ? 'open' : 'met',
    review.queries ? `${plural(review.queries, 'query')} open` : 'No query open');

  if (materiality.threshold == null) {
    add('material', 'No accepted difference is material', 'unchecked', 'Reported NAV is not on file, so materiality cannot be set');
  } else {
    const large = materiality.acceptedAtOrAbove;
    add('material', 'No accepted difference is material', large.length ? 'confirm' : 'met',
      large.length
        ? `${plural(large.length, 'item')} accepted at or above materiality of ${money(materiality.threshold)}: ${large.map((item) => `${item.title} (${money(Math.abs(item.navEffect))})`).join('; ')}. Each needs a second source confirming the administrator's figure`
        : `None at or above ${money(materiality.threshold)}`);
    const over = materiality.acceptedTotal >= materiality.threshold;
    add('aggregate', 'Accepted differences together are not material', over ? 'confirm' : 'met',
      `${money(materiality.acceptedTotal)} accepted in all, against materiality of ${money(materiality.threshold)}`);
  }

  return { done: criteria.every((item) => item.status === 'met' || item.status === 'confirm'), materiality, criteria };
}
