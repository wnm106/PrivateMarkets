/**
 * A fund's European waterfall, told investor by investor and in total (docs/FUND_ACCOUNTING.md,
 * section 8). Pure. Each owner whose class pays carry runs its own dated contributions and
 * distributions through the one waterfall interpreter (waterfall.ts): capital back, the preferred
 * return from each of its own contribution days, the catch-up, then the split, on its share of
 * what a liquidation at net assets would pay. The fund's waterfall is those owners' added up, so
 * the Fees and carry tab, the Waterfall tab and the Investor waterfall tab are one calculation.
 *
 * Investor closes: an owner admitted at a later close pays in at that close (the rebalancing call),
 * so its preferred return starts there. An earlier owner is paid back at the close as a return of
 * capital that pays no preferred return (what it had accrued to that day stays owed), so the later
 * owners' equalisation interest, which passes between owners and is not capital, is left out.
 */
import type { CapitalEventRead, CapitalRead, CapitalStory } from './capital';
import type { CapitalAccountsStory } from './capital-accounts';
import { preferredLedger, runWaterfall, standardTiers, type CarryTerms, type DatedFlow } from './waterfall';

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100 + 0;
const num = (value: unknown) => Number(value) || 0;
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

export interface WaterfallTermsRead { carryRate: number; preferredRate: number; compounding: 'SIMPLE' | 'COMPOUND'; catchUpShare: number; note?: string | null }
export interface WaterfallInput {
  read: CapitalRead;
  story: CapitalStory;
  /** The period's end day: the waterfall is run as of this day. */
  to: string;
  terms: WaterfallTermsRead | null;
  /** Carry already accrued in the ledger, added back to net assets when they are shared without capital accounts. */
  carryAccrued?: number;
  accounts?: CapitalAccountsStory | null;
}

type Detail = Record<string, unknown>;
const detailOf = (event: CapitalEventRead) => (event.detail || {}) as Detail;
const closeKeyOf = (event: CapitalEventRead) => text(detailOf(event).closeKey);

export interface WaterfallClose {
  key: string; number: number; label: string; date: string;
  /** The owners admitted or increased, with the commitment each added. */
  admitted: Array<{ code: string; owner: string; commitment: number }>;
  commitmentAfter: number;
  paysIn: number; paidBack: number; interest: number; feeCatchUp: number;
}

/** The fund's closes from the events that carry a close key, oldest first, numbered as the close recorded or in order. */
function closesOf(read: CapitalRead, to: string, ownerName: Map<string, string>): WaterfallClose[] {
  const groups = new Map<string, CapitalEventRead[]>();
  for (const event of read.events) {
    if (event.status !== 'ACTIVE' || event.date > to) continue;
    const key = closeKeyOf(event);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(event);
  }
  const ordered = [...groups].map(([key, events]) => ({ key, events, date: events.map((event) => event.date).sort()[0] })).sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  return ordered.map((group, index) => {
    const tag = (detailOf(group.events[0]).close || {}) as Detail;
    const number = num(tag.number) || index + 1;
    const lines = (kind: CapitalEventRead['kind'], pick?: (event: CapitalEventRead) => boolean) => group.events.filter((event) => event.kind === kind && (!pick || pick(event))).flatMap((event) => event.lines || []);
    const sum = (rows: Array<{ amount: number }>) => round(rows.reduce((total, row) => total + num(row.amount), 0));
    const commitments = new Map<string, number>();
    for (const line of lines('COMMITMENT')) if (num(line.amount) > 0) commitments.set(line.interest, round((commitments.get(line.interest) || 0) + num(line.amount)));
    const commitmentAfter = round(read.events.filter((event) => event.status === 'ACTIVE' && event.kind === 'COMMITMENT' && event.date <= group.date).reduce((total, event) => total + (event.lines || []).reduce((part, line) => part + num(line.amount), 0), 0));
    const equalisation = lines('EQUALISATION').filter((line) => num(line.amount) > 0);
    return {
      key: group.key, number, label: text(tag.label) || `Close ${number}`, date: group.date,
      admitted: [...commitments].map(([code, commitment]) => ({ code, owner: ownerName.get(code) || code, commitment })),
      commitmentAfter,
      paysIn: sum(lines('CALL', (event) => !detailOf(event).outsideCommitment)),
      paidBack: sum(lines('DISTRIBUTION')),
      interest: round(sum(equalisation) + sum(lines('CALL', (event) => text(detailOf(event).purpose) === 'Equalisation interest'))),
      feeCatchUp: sum(lines('CALL', (event) => text(detailOf(event).purpose) === 'Management fee catch-up')),
    };
  });
}

interface OwnerFlow extends DatedFlow { kind: 'CALL' | 'DISTRIBUTION' | 'TRANSFER'; label: string; closeNumber: number | null }

/** Each owner's dated contributions and distributions, in the order they happened, with what each was and the close it belongs to. */
function flowsByOwner(read: CapitalRead, to: string, closes: WaterfallClose[]): Map<string, OwnerFlow[]> {
  const closeNumber = new Map(closes.map((row) => [row.key, row.number]));
  const out = new Map<string, OwnerFlow[]>();
  const of = (code: string) => { if (!out.has(code)) out.set(code, []); return out.get(code)!; };
  const live = read.events.filter((event) => event.status === 'ACTIVE' && event.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.recordedAt).localeCompare(String(b.recordedAt)) || a.key.localeCompare(b.key));
  for (const event of live) {
    const detail = detailOf(event);
    const key = closeKeyOf(event);
    const close = key ? closeNumber.get(key) ?? null : null;
    if (event.kind === 'TRANSFER') {
      const from = of(String(detail.from));
      const target = of(String(detail.to));
      const fraction = Math.min(1, Math.max(0, num(detail.fraction)));
      const capital = round(from.reduce((total, flow) => total + flow.amount, 0) * fraction);
      if (capital !== 0) {
        from.push({ date: event.date, amount: -capital, capitalOnly: true, kind: 'TRANSFER', label: 'Transfer out', closeNumber: null });
        target.push({ date: event.date, amount: capital, kind: 'TRANSFER', label: 'Transfer in', closeNumber: null });
      }
      continue;
    }
    if (event.kind !== 'CALL' && event.kind !== 'DISTRIBUTION') continue;
    const purpose = text(detail.purpose);
    const rebalancing = event.kind === 'DISTRIBUTION' && Boolean(key);
    const label = event.kind === 'CALL'
      ? purpose === 'Rebalancing' ? 'Rebalancing call' : purpose || 'Capital call'
      : rebalancing ? 'Rebalancing: paid back' : text(detail.character) || 'Distribution';
    for (const line of event.lines || []) {
      const amount = num(line.amount);
      if (amount === 0) continue;
      of(line.interest).push({ date: event.date, amount: event.kind === 'CALL' ? amount : -amount, capitalOnly: rebalancing, kind: event.kind, label, closeNumber: close });
    }
  }
  return out;
}

/** The fund's waterfall by owner and in total, as of the end day, run on a liquidation at net assets. Null without a fund's owners. */
export function waterfallStory(input: WaterfallInput) {
  const { read, story, to } = input;
  if (!story.interests.length) return null;
  const classOf = new Map(story.classes.map((row) => [row.code, row]));
  const ownerName = new Map(read.interests.map((row) => [row.code, row.ownerName]));
  const closes = closesOf(read, to, ownerName);
  const flows = flowsByOwner(read, to, closes);
  const firstClose = new Map<string, WaterfallClose>();
  for (const close of closes) for (const row of close.admitted) if (!firstClose.has(row.code)) firstClose.set(row.code, close);

  const terms: CarryTerms | null = input.terms ? { carryRate: num(input.terms.carryRate), preferredRate: num(input.terms.preferredRate), compounding: input.terms.compounding, catchUpShare: num(input.terms.catchUpShare) } : null;
  const paying = story.interests.filter((row) => classOf.get(row.classCode)?.carry === 'PAYS' && (row.status === 'ACTIVE' || row.netContributed !== 0 || row.called !== 0));
  const receivers = story.interests.filter((row) => classOf.get(row.classCode)?.carry === 'RECEIVES').map((row) => row.owner);
  const notPaying = story.interests.filter((row) => !paying.includes(row) && classOf.get(row.classCode)?.carry !== 'RECEIVES').map((row) => ({ code: row.code, owner: row.owner, className: row.className, commitment: row.commitment, why: classOf.get(row.classCode)?.carry === 'NONE' ? 'Its class pays no carry' : 'Not active' }));

  // What each paying owner would receive on a liquidation: its capital account before carry, or, with no accounts, net assets by capital put in.
  const accountOf = new Map((input.accounts?.accounts || []).map((row) => [row.code, row]));
  const payingContributed = round(paying.reduce((total, row) => total + row.netContributed, 0));
  const netAssetsBefore = story.netAssets === null ? null : round(num(story.netAssets) + num(input.carryAccrued));
  const distributable = (code: string, netContributed: number) => {
    const account = accountOf.get(code);
    if (account) return Math.max(0, round(account.inception.closing - account.inception.carry));
    if (netAssetsBefore === null || story.totals.netContributed <= 0 || payingContributed <= 0) return 0;
    const share = Math.min(1, Math.max(0, payingContributed / story.totals.netContributed));
    return Math.max(0, round(netAssetsBefore * share * (netContributed / payingContributed)));
  };
  const basis = input.accounts ? 'Each owner\'s capital account before carry' : 'Net assets before carry, shared by capital put in less taken out';

  const waitingOn = !terms ? 'Set the carry terms under Fees and carry.'
    : !paying.length ? 'No owner is in a class that pays carry.'
    : story.netAssets === null && !input.accounts ? 'The fund has no net assets to run through the waterfall yet.'
    : null;
  const tiers = terms ? standardTiers(terms) : [];

  const owners = paying.map((row) => {
    const own = flows.get(row.code) || [];
    const ledger = terms ? preferredLedger(own, terms, to) : null;
    const available = distributable(row.code, row.netContributed);
    const run = terms && ledger ? runWaterfall(available, { capital: ledger.capital, preferred: ledger.preferred, carryRate: terms.carryRate }, tiers) : null;
    const contributed = round(own.filter((flow) => flow.kind !== 'TRANSFER' && flow.amount > 0).reduce((total, flow) => total + flow.amount, 0));
    const returned = round(own.filter((flow) => flow.kind !== 'TRANSFER' && flow.amount < 0).reduce((total, flow) => total - flow.amount, 0));
    const gp = run ? round(run.gp) : 0;
    const lp = run ? round(run.lp) : 0;
    const profit = round(available - row.netContributed);
    const close = firstClose.get(row.code) || null;
    return {
      code: row.code, owner: row.owner, ownerId: row.ownerId, className: row.className, classCode: row.classCode,
      closeNumber: close ? close.number : null, closeLabel: close ? close.label : null, closeDate: close ? close.date : row.admittedOn,
      commitment: row.commitment, contributed, returned, netContributed: row.netContributed,
      capital: ledger ? ledger.capital : row.netContributed, preferredAccrued: ledger ? ledger.accrued : 0, preferredOutstanding: ledger ? ledger.preferred : 0,
      distributable: available, profit,
      tiers: (run?.tiers || []).map((tier) => ({ key: tier.key, label: tier.label, total: round(tier.total), gp: round(tier.gp), lp: round(tier.lp) })),
      carry: gp, toInvestor: lp, left: run ? round(run.left) : 0,
      carryPercentOfProfit: profit > 0 ? round((gp / profit) * 100) : 0,
      netMultiple: contributed > 0 ? Math.round(((lp + returned) / contributed) * 10000) / 10000 : null as number | null,
      steps: (ledger?.steps || []).map((step) => ({
        date: step.date, asOf: step.flow === null,
        what: step.flow ? (step.flow as OwnerFlow).label : 'Preferred return accrued to the as-of day',
        close: step.flow ? (step.flow as OwnerFlow).closeNumber : null,
        amount: step.flow ? round(step.flow.amount) : 0, days: step.days, accrued: round(step.accrued),
        toPreferred: round(step.toPreferred), toCapital: round(step.toCapital),
        capital: round(step.capital), preferred: round(step.preferred),
      })),
    };
  });

  const sum = (pick: (row: (typeof owners)[number]) => number) => round(owners.reduce((total, row) => total + pick(row), 0));
  const fundTiers = tiers.map((tier, index) => ({
    key: tier.key, label: tier.label,
    total: round(owners.reduce((total, row) => total + (row.tiers[index]?.total || 0), 0)),
    gp: round(owners.reduce((total, row) => total + (row.tiers[index]?.gp || 0), 0)),
    lp: round(owners.reduce((total, row) => total + (row.tiers[index]?.lp || 0), 0)),
  }));
  const earned = sum((row) => row.carry);
  const profit = sum((row) => row.profit);
  const fund = {
    payingOwners: owners.length, distributable: sum((row) => row.distributable),
    contributed: sum((row) => row.contributed), returned: sum((row) => row.returned), netContributed: sum((row) => row.netContributed),
    unreturnedCapital: sum((row) => row.capital), preferredOutstanding: sum((row) => row.preferredOutstanding), preferredAccrued: sum((row) => row.preferredAccrued),
    tiers: fundTiers, earned, toOwners: sum((row) => row.toInvestor), profit,
    carryPercentOfProfit: profit > 0 ? round((earned / profit) * 100) : 0,
    netAssetsBeforeCarry: netAssetsBefore,
  };

  const flags: string[] = [];
  if (input.accounts && input.accounts.tie && !input.accounts.tie.agrees) flags.push(`The owners' capital accounts add to ${input.accounts.tie.owners.toFixed(2)} and the ledger's net assets are ${input.accounts.tie.ledger.toFixed(2)}, so what each owner would receive rests on accounts that do not yet tie.`);
  for (const row of owners) if (row.left > 0.005) flags.push(`${row.owner}: ${row.left.toFixed(2)} is left after the last tier. The tiers need a final split with no limit.`);

  return {
    asOf: to,
    terms: terms ? { ...terms, carryPercent: round(terms.carryRate * 100), preferredPercent: round(terms.preferredRate * 100), catchUpPercent: round(terms.catchUpShare * 100), note: input.terms?.note ?? null } : null,
    basis, waitingOn, receivers, closes, owners, notPaying, fund, tiers: tiers.map((tier) => ({ key: tier.key, label: tier.label })), flags,
  };
}
export type WaterfallStory = NonNullable<ReturnType<typeof waterfallStory>>;
