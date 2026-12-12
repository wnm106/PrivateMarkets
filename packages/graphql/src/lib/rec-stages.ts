/**
 * The four sign-off points a fund's close goes through: the pack is in, the agent
 * has reviewed it, the controller has cleared what needs a person, and a person
 * certifies. The agent prepares the first two and decides nothing; the last two
 * are a person's. Each point has one owner, a state and a date it is due.
 *
 * The tie-out checks, positions, roll-forward and drift are not points of their
 * own: they are what the agent goes over at point 2 and the evidence a person
 * opens at point 3. Matching bank transactions to cash flows is an operations
 * task, worked on the Operations hub; the close checks only that closing cash
 * ties to the bank statement.
 *
 * Read from the reconciliation the pages draw (buildReview) and its break
 * summary, never worked out again. The work queue and the fund's close page both
 * call this, so a point reads the same on both.
 */

import { addDays, type RecReview } from './fund-rec';
import { summarizeBreaks, type BreakSummary } from './nav-breaks';

export type StageKey = 'pack' | 'agent' | 'review' | 'certify';

/**
 * done: nothing left at the point. open: something to settle. blocked: it waits on the administrator.
 * waiting: an earlier point has to finish first, or the pack is not on file. ready: the point's own act can be taken now
 * (submit the review, certify the NAV).
 */
export type StageState = 'done' | 'open' | 'blocked' | 'waiting' | 'ready';

export interface StageDef {
  key: StageKey;
  label: string;
  /** The question the point answers. */
  question: string;
  /** What happens at the point, and who does it. */
  guide: string;
  /** Who acts at the point: the agent, or a person's role. */
  who: 'Agent' | 'Controller' | 'Approver';
  /** The page's tabs that belong to the point, first one opens first. */
  tabs: string[];
}

export interface RecStage extends StageDef {
  number: number;
  state: StageState;
  /** Things left to settle at the point. */
  open: number;
  detail: string;
  /** Who has the point: the person the fund names for it, or the role when it names none. */
  owner: string;
  due: string;
  overdue: boolean;
}

export const STAGES: StageDef[] = [
  {
    key: 'pack', label: 'Pack in', who: 'Agent',
    question: 'Is everything the close needs on file?',
    guide: 'The administrator\'s pack is read and loaded when it arrives, and each input the reconciliation reads is checked. A gap here is a record to load or a pack to chase, not a break.',
    tabs: ['inputs'],
  },
  {
    key: 'agent', label: 'Agent review', who: 'Agent',
    question: 'What did the agent find, and what did it check and find sound?',
    guide: 'The reconciling agent goes over every check, position and line: it writes up each break and open item with a suggested decision, names one cause where several entries share it, looks behind the ties, and raises what the checks cannot see. It decides nothing.',
    tabs: ['agent'],
  },
  {
    key: 'review', label: 'Controller review', who: 'Controller',
    question: 'What needs you, and what is with the administrator?',
    guide: 'Decide what needs you, confirm the suggestions that are safe to confirm together, and send the queries. The evidence tabs hold the figures behind each entry. When nothing is left, submit the review for certification.',
    tabs: ['breaks', 'stmt', 'integrity', 'pack', 'fees', 'positions', 'val', 'roll', 'drift'],
  },
  {
    key: 'certify', label: 'Certify', who: 'Approver',
    question: 'Can the NAV be certified?',
    guide: 'Read what was decided: the material items, what was accepted in total, what the agent raised and how each was settled. Then certify the NAV.',
    tabs: ['close'],
  },
];

/** Every statement and pack check is settled at the controller's review. */
export function stageOfCheck(_id: string): StageKey {
  return 'review';
}

/** The point a page tab belongs to. */
export function stageOfTab(tab: string): StageKey {
  return STAGES.find((stage) => stage.tabs.includes(tab))?.key ?? 'review';
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The close step each point is due with, so the dates follow the fund's close lag as they always have. */
const DUE_STEP: Record<StageKey, string> = { pack: 'pack', agent: 'statements', review: 'signoff', certify: 'certify' };

export function recStages(review: RecReview, breaks: BreakSummary = summarizeBreaks(review)): RecStage[] {
  const hasPack = Boolean(review.statementId);
  const today = addDays(review.targetDate, -review.daysToTarget);
  const { counts } = breaks;
  const gate = review.gate;

  const settle = (key: StageKey): Pick<RecStage, 'state' | 'open' | 'detail'> => {
    switch (key) {
      case 'pack': {
        const missing = review.readiness.filter((item) => item.required && !item.ok).length;
        const parts = review.pack.components.filter((part) => part.required && part.status === 'Not on file').length;
        const open = missing + parts;
        if (!hasPack) {
          const late = review.steps.find((step) => step.key === 'pack')?.overdue;
          return { state: 'waiting', open: 1, detail: late ? 'The administrator pack is late' : 'Waiting on the administrator pack' };
        }
        return { state: open ? 'open' : 'done', open, detail: open ? `${plural(open, 'input')} not on file` : 'Everything is on file' };
      }
      case 'agent': {
        if (!hasPack) return { state: 'waiting', open: 0, detail: 'Starts when the pack is loaded' };
        if (!review.agentReviewed) return { state: 'open', open: 1, detail: 'The agent has not been over this period' };
        const said = [
          counts.verified ? `${plural(counts.verified, 'tie')} looked behind` : '',
          review.findings.length ? `${plural(review.findings.length, 'finding')} raised` : '',
          counts.suggested ? `${plural(counts.suggested, 'suggestion')} waiting` : '',
        ].filter(Boolean);
        return { state: 'done', open: 0, detail: said.length ? said.join(', ') : 'Reviewed: nothing raised beyond the checks' };
      }
      case 'review': {
        if (!hasPack) return { state: 'waiting', open: 0, detail: 'Starts when the pack is loaded' };
        if (review.certified) return { state: 'done', open: 0, detail: 'Reviewed and certified' };
        const open = counts.needs + counts.confirm;
        const said = [
          counts.needs ? `${counts.needs} need${counts.needs === 1 ? 's' : ''} you` : '',
          counts.confirm ? `${counts.confirm} to confirm` : '',
          counts.waiting ? `${counts.waiting} with the administrator` : '',
        ].filter(Boolean);
        if (open) return { state: 'open', open, detail: said.join(', ') };
        if (counts.waiting) return { state: 'blocked', open: counts.waiting, detail: said.join(', ') };
        if (gate.submitted) return { state: 'done', open: 0, detail: `Submitted by ${gate.submitted.by}${gate.submitted.at ? ` on ${gate.submitted.at}` : ''}` };
        if (gate.canSubmit) return { state: 'ready', open: 0, detail: 'Nothing is left: submit the review for certification' };
        return { state: 'open', open: 1, detail: gate.submitBlock ?? 'Not ready to submit' };
      }
      default: {
        if (review.certified) return { state: 'done', open: 0, detail: 'NAV certified' };
        if (review.canCertify) return { state: 'ready', open: 0, detail: gate.twoPerson ? 'Ready to certify, by someone other than the reviewer' : 'Ready to certify' };
        return { state: 'waiting', open: 0, detail: hasPack ? 'After the review is submitted' : 'Waiting on the administrator pack' };
      }
    }
  };

  return STAGES.map((def, index) => {
    const result = settle(def.key);
    const due = review.steps.find((step) => step.key === DUE_STEP[def.key])?.due ?? review.targetDate;
    const owner = def.key === 'review' ? gate.controller ?? 'Fund controller'
      : def.key === 'certify' ? gate.approver ?? (gate.twoPerson ? 'A second person' : 'Approver')
        : 'Reconciling agent';
    return { ...def, number: index + 1, ...result, owner, due, overdue: result.state !== 'done' && due < today };
  });
}

/** The first point with something to do: the pack while it is awaited, certify when every point is settled. */
export function currentStage(stages: RecStage[]): RecStage {
  return stages.find((stage) => stage.state !== 'done') ?? stages[stages.length - 1];
}
