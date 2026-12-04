/**
 * The stages a fund's close goes through, in the order a reconciler works them:
 * inputs, NAV, positions, roll-forward, cash, then sign-off.
 *
 * Read from the reconciliation the pages draw (buildReview), never worked out
 * again. The close board and the fund's close page both call this, so a stage
 * reads the same on both.
 */

import { openBreak, type RecItem, type RecReview } from './fund-rec';

export type StageKey = 'inputs' | 'nav' | 'positions' | 'roll' | 'cash' | 'signoff';

/**
 * done: nothing left in the stage. open: something to settle. blocked: an item is with the administrator.
 * waiting: what the stage checks is not on file yet. ready: sign-off only, every stage is settled and the NAV can be certified.
 */
export type StageState = 'done' | 'open' | 'blocked' | 'waiting' | 'ready';

export interface StageDef {
  key: StageKey;
  label: string;
  /** The question the stage answers. */
  question: string;
  /** What the reconciler does in the stage. */
  guide: string;
  /** The page's tabs that belong to the stage, first one opens first. */
  tabs: string[];
  /** The review items the stage settles. */
  itemTabs: Array<RecItem['tab']>;
}

export interface RecStage extends StageDef {
  number: number;
  state: StageState;
  /** Things left to settle in the stage: breaks, open review items, inputs not on file. */
  open: number;
  detail: string;
}

/** Cash matching as the cash reconciliation read it. Left out on the close board, which reads the bank tie only. */
export interface StageCash {
  tied: boolean;
  openFlowCount: number;
  openTxnCount: number;
}

export const STAGES: StageDef[] = [
  {
    key: 'inputs', label: 'Inputs', question: 'Is everything the close needs on file?',
    guide: 'Check the administrator pack, the prior certification, marks, roll-forward and bank statement are loaded. A gap here is a record to load, not a break.',
    tabs: ['inputs'], itemTabs: [],
  },
  {
    key: 'nav', label: 'NAV', question: 'Do the administrator\'s statements tie, and do fees agree with ours?',
    guide: 'Compare the NAV statement line by line with our figures, clear every statement and pack check that breaks, and decide the fee items.',
    tabs: ['stmt', 'integrity', 'pack', 'fees'], itemTabs: ['fees'],
  },
  {
    key: 'positions', label: 'Positions', question: 'Does each position agree with the administrator?',
    guide: 'Compare our book with the administrator\'s schedule of investments position by position, then review marks against the valuation agent and the interest accruals. Accept, adjust or query each difference.',
    tabs: ['positions', 'val'], itemTabs: ['pos', 'val'],
  },
  {
    key: 'roll', label: 'Roll-forward', question: 'Does each position roll from last period to this one?',
    guide: 'Walk opening value through cash flows and P&L to ending value, tie it to the statements, and explain each large move since the prior period.',
    tabs: ['roll', 'drift'], itemTabs: ['drift'],
  },
  {
    key: 'cash', label: 'Cash', question: 'Does cash agree with the bank?',
    guide: 'Match bank transactions to cash flows, approve the proposed matches, and book an adjustment for anything left with a reason.',
    tabs: ['cash'], itemTabs: [],
  },
  {
    key: 'signoff', label: 'Sign-off', question: 'What is left, and can the NAV be certified?',
    guide: 'Read everything still between the period and sign-off, record the reviewer sign-off, and certify the NAV.',
    tabs: ['breaks', 'close'], itemTabs: [],
  },
];

/** Which stage settles each statement check. Checks not named here, and every pack check, are NAV checks. */
const CHECK_STAGE: Record<string, StageKey> = {
  schedule: 'positions', positions: 'positions', invRoll: 'roll', cashCf: 'cash', bank: 'cash',
};

export function stageOfCheck(id: string): StageKey {
  return CHECK_STAGE[id] ?? 'nav';
}

/** The stage a page tab belongs to. */
export function stageOfTab(tab: string): StageKey {
  return STAGES.find((stage) => stage.tabs.includes(tab))?.key ?? 'signoff';
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function recStages(review: RecReview, cash?: StageCash | null): RecStage[] {
  const hasPack = Boolean(review.statementId);
  const checkBreaks = (stage: StageKey) => review.checks.filter((check) => openBreak(check) && stageOfCheck(check.id) === stage).length;
  const unsettled = (tabs: Array<RecItem['tab']>) => review.items.filter((item) => tabs.includes(item.tab) && item.decision !== 'ACCEPT' && item.decision !== 'ADJUST');
  const queried = (tabs: Array<RecItem['tab']>) => unsettled(tabs).filter((item) => item.decision === 'QUERY').length;

  const settle = (def: StageDef, breaks: number, extra: string[] = []): Pick<RecStage, 'state' | 'open' | 'detail'> => {
    if (!hasPack) return { state: 'waiting', open: 0, detail: 'Waiting on the administrator pack' };
    const items = unsettled(def.itemTabs).length;
    const asked = queried(def.itemTabs);
    const open = breaks + items;
    const said = [breaks ? plural(breaks, 'break') : '', items ? `${plural(items, 'item')} to decide` : '', ...extra].filter(Boolean);
    return { state: asked ? 'blocked' : open ? 'open' : 'done', open, detail: said.length ? said.join(', ') : 'Nothing to settle' };
  };

  const out: RecStage[] = STAGES.map((def, index) => {
    const base = { ...def, number: index + 1 };
    switch (def.key) {
      case 'inputs': {
        const missing = review.readiness.filter((item) => item.required && !item.ok).length;
        const parts = review.pack.components.filter((part) => part.required && part.status === 'Not on file').length;
        const open = missing + parts;
        if (!hasPack) return { ...base, state: 'waiting', open, detail: 'Waiting on the administrator pack' };
        return { ...base, state: open ? 'open' : 'done', open, detail: open ? `${plural(open, 'input')} not on file` : 'Everything is on file' };
      }
      case 'nav':
        return { ...base, ...settle(def, checkBreaks('nav')) };
      case 'positions': {
        const result = settle(def, checkBreaks('positions'));
        if (!hasPack || result.open) return { ...base, ...result };
        if (review.holdings.present && !review.holdings.bookOnFile) return { ...base, state: 'waiting', open: 0, detail: 'Our position book is not on file for the period' };
        if (!review.holdings.present) return { ...base, ...result, detail: 'No administrator schedule of investments: positions agree in total on the statements' };
        return { ...base, ...result, detail: review.holdings.note.replace(/\.$/, '') };
      }
      case 'roll': {
        if (hasPack && !review.roll.present) {
          const drift = settle(def, 0);
          return { ...base, state: drift.open ? drift.state : 'waiting', open: drift.open, detail: drift.open ? `${drift.detail}; no roll-forward loaded` : 'No position roll-forward loaded' };
        }
        const rollBreak = review.roll.present && review.steps.find((step) => step.key === 'roll')?.state === 'Blocked' ? 1 : 0;
        return { ...base, ...settle(def, checkBreaks('roll') + rollBreak) };
      }
      case 'cash': {
        const bank = review.checks.find((check) => check.id === 'bank');
        const unmatched = cash ? cash.openFlowCount + cash.openTxnCount : 0;
        const breaks = checkBreaks('cash');
        if (hasPack && (!bank || bank.result === 'Missing') && !unmatched && !breaks) return { ...base, state: 'waiting', open: 0, detail: 'No bank statement on file' };
        const result = settle(def, breaks, unmatched ? [plural(unmatched, 'unmatched item')] : []);
        if (!cash && result.state === 'done') return { ...base, ...result, detail: 'Closing cash ties to the bank; matching is read on the fund\'s close' };
        return { ...base, ...result, open: result.open + unmatched, state: result.state === 'done' && unmatched ? 'open' : result.state };
      }
      default:
        return { ...base, state: 'done', open: 0, detail: '' };
    }
  });

  const signoff = out[out.length - 1];
  const left = out.slice(0, -1).reduce((total, stage) => total + stage.open, 0);
  if (review.certified) Object.assign(signoff, { state: 'done', open: 0, detail: 'NAV certified' });
  else if (review.canCertify) Object.assign(signoff, { state: 'ready', open: 0, detail: 'Ready to certify' });
  else if (!hasPack) Object.assign(signoff, { state: 'waiting', open: 0, detail: 'Waiting on the administrator pack' });
  else Object.assign(signoff, { state: review.queries ? 'blocked' : 'open', open: left, detail: review.certifyBlock ?? 'Not ready to certify' });
  return out;
}

/** The first stage with something to do: inputs while the pack is awaited, sign-off when every stage is settled. */
export function currentStage(stages: RecStage[]): RecStage {
  if (stages[0].state === 'waiting') return stages[0];
  return stages.find((stage) => stage.state === 'open' || stage.state === 'blocked') ?? stages[stages.length - 1];
}
