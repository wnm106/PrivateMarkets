/**
 * Writes supabase/seed/halyard_investors_and_closes.sql: Halyard Senior Credit Fund II's investors
 * in three closes, as capital events, so Fund > Waterfall and Fund > Investor waterfall have a
 * European waterfall to run over investors who came in at different times.
 *
 *   npx tsx scripts/seed-gen/halyard-investor-closes.ts
 *
 * Each later close is worked out by the same interpreter the screen books it with
 * (fund-accounting/closes.ts) and each ordinary call is shared the way the screen shares it
 * (shareCapitalEvent), so the seed is what a person would have booked, not a second calculation.
 * The seed itself is plain SQL that calls the book's own functions.
 *
 * Capital is kept as the owners' record only (the fund's CAPITAL part stays Off), so nothing posts
 * to the ledger. Every call is dated on or before 2025-12-31, and the last call is sized so the
 * owners' net capital is exactly the fund's opening net assets on 2026-01-01 (346,530,693.07), which
 * lets the capital accounts tie to the ledger's net assets at any day in 2026.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { share } from '../../packages/graphql/src/lib/fund-accounting/allocate';
import { capitalStory, shareCapitalEvent, type CapitalEventRead, type CapitalRead } from '../../packages/graphql/src/lib/fund-accounting/capital';
import { investorClose } from '../../packages/graphql/src/lib/fund-accounting/closes';

const OPENING_NET_ASSETS = 346530693.07;
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

type Kind = 'INVESTOR' | 'GENERAL_PARTNER' | 'AFFILIATE';
const CLASSES = [
  { code: 'FOUNDER', name: 'Founder limited partners', feeRate: 0.0125, feeBase: 'COMMITMENT', carry: 'PAYS' },
  { code: 'LP', name: 'Limited partners', feeRate: 0.015, feeBase: 'COMMITMENT', carry: 'PAYS' },
  { code: 'GPCOM', name: 'General partner commitment', feeRate: null, feeBase: 'COMMITMENT', carry: 'NONE' },
  { code: 'CARRY', name: 'Carried interest', feeRate: null, feeBase: 'COMMITMENT', carry: 'RECEIVES' },
] as const;
interface Owner { code: string; name: string; entity: string | null; kind: Kind; cls: string; commitment: number; close: number }
const OWNERS: Owner[] = [
  { code: 'EASTBROOK', name: 'Eastbrook Pension Plan', entity: 'HSCF2-INV-eastbrook', kind: 'INVESTOR', cls: 'FOUNDER', commitment: 70_000_000, close: 1 },
  { code: 'NORTHGATE', name: "Northgate Teachers' Retirement", entity: 'HSCF2-INV-northgate', kind: 'INVESTOR', cls: 'FOUNDER', commitment: 60_000_000, close: 1 },
  { code: 'CRESTLINE', name: 'Crestline Insurance Co.', entity: 'HSCF2-INV-crestline', kind: 'INVESTOR', cls: 'LP', commitment: 45_000_000, close: 1 },
  { code: 'MARLOW', name: 'Marlow Family Office', entity: 'HSCF2-INV-marlow', kind: 'INVESTOR', cls: 'LP', commitment: 15_000_000, close: 1 },
  { code: 'GP', name: 'GP and affiliates', entity: 'HSCF2-INV-gp', kind: 'GENERAL_PARTNER', cls: 'GPCOM', commitment: 10_000_000, close: 1 },
  { code: 'LAKESHORE', name: 'Lakeshore Insurance', entity: 'HSCF2-INV-lakeshore', kind: 'INVESTOR', cls: 'LP', commitment: 45_000_000, close: 2 },
  { code: 'ASHFORD', name: 'Ashford Endowment', entity: 'HSCF2-INV-ashford', kind: 'INVESTOR', cls: 'LP', commitment: 40_000_000, close: 2 },
  { code: 'STERLING', name: 'Sterling Wealth Platform', entity: 'HSCF2-INV-sterling', kind: 'INVESTOR', cls: 'LP', commitment: 25_000_000, close: 2 },
  { code: 'BRANDT', name: 'Brandt Holdings', entity: 'HSCF2-INV-brandt', kind: 'INVESTOR', cls: 'LP', commitment: 35_000_000, close: 3 },
  { code: 'OAKHAVEN', name: 'Oakhaven Foundation', entity: 'HSCF2-INV-oakhaven', kind: 'INVESTOR', cls: 'LP', commitment: 30_000_000, close: 3 },
  { code: 'PINNACLE', name: 'Pinnacle Re', entity: 'HSCF2-INV-pinnacle', kind: 'INVESTOR', cls: 'LP', commitment: 45_000_000, close: 3 },
  { code: 'CALDER', name: 'Calder Family Trust', entity: 'HSCF2-INV-calder', kind: 'INVESTOR', cls: 'LP', commitment: 10_000_000, close: 3 },
];
const CARRY_OWNER: Owner = { code: 'GPCARRY', name: 'Halyard GP carry vehicle', entity: null, kind: 'AFFILIATE', cls: 'CARRY', commitment: 0, close: 1 };
const CLOSES = [
  { number: 1, label: 'First close', date: '2025-09-30' },
  { number: 2, label: 'Second close', date: '2025-11-05' },
  { number: 3, label: 'Third close', date: '2025-12-03' },
];
const EQUALISATION_RATE = 0.07;

// What is booked, in order: each step is one RPC call in the seed.
type Step =
  | { rpc: 'event'; key: string; kind: 'CALL' | 'RECEIPT' | 'PAYMENT'; date: string; lines: Array<{ interest: string; amount: number }>; detail: Record<string, unknown> }
  | { rpc: 'close'; key: string; date: string; events: Array<{ kind: string; lines: Array<{ interest: string; amount: number }>; detail: Record<string, unknown> }>; detail: Record<string, unknown> };
const steps: Step[] = [];
const events: CapitalEventRead[] = [];
let clock = 0;
const read = (to: string): CapitalRead => ({
  from: '2025-01-01', to, canManage: true, keptBy: 'OFF',
  classes: CLASSES.map((row) => ({ code: row.code, name: row.name, measure: 'CAPITAL' as const, feeRate: row.feeRate, feeBase: row.feeBase, carry: row.carry, investments: null, status: 'ACTIVE' })),
  interests: [...OWNERS, CARRY_OWNER].map((row) => ({ code: row.code, ownerId: null, ownerName: row.name, ownerKind: row.kind, classCode: row.cls, feeOverride: false, feeRate: null, excused: [], admittedOn: null, note: null, status: 'ACTIVE' })),
  events, ledger: [], figures: null,
});
const remember = (key: string, kind: CapitalEventRead['kind'], date: string, lines: Array<{ interest: string; amount: number }>, detail: Record<string, unknown>) => {
  events.push({ key, version: 1, kind, date, amount: round(lines.reduce((sum, line) => sum + Math.max(0, line.amount), 0)), lines, detail: detail as CapitalEventRead['detail'], posts: false, status: 'ACTIVE', recordedAt: new Date(Date.UTC(2025, 0, 1, 0, 0, ++clock)).toISOString() });
};
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** The cash against a call or a payment: the owners pay in, and are paid, five days later. */
function settle(key: string, date: string, calls: Array<{ interest: string; amount: number }>, payments: Array<{ interest: string; amount: number }>) {
  const on = addDays(date, 5);
  if (calls.length) { steps.push({ rpc: 'event', key: `receipt:${key}`, kind: 'RECEIPT', date: on, lines: calls, detail: { note: `Received against ${key}` } }); remember(`receipt:${key}`, 'RECEIPT', on, calls, {}); }
  if (payments.length) { steps.push({ rpc: 'event', key: `payment:${key}`, kind: 'PAYMENT', date: on, lines: payments, detail: { note: `Paid against ${key}` } }); remember(`payment:${key}`, 'PAYMENT', on, payments, {}); }
}

function ordinaryCall(date: string, amount: number, note: string) {
  const story = capitalStory(read(date))!;
  const placed = shareCapitalEvent('CALL', amount, story);
  if (placed.short > 0) throw new Error(`The call on ${date} is ${placed.short} more than the owners have left to call.`);
  const lines = placed.lines.map((row) => ({ interest: row.interest, amount: row.amount }));
  const key = `call:${date}`;
  const detail = { purpose: 'Investment call', note };
  steps.push({ rpc: 'event', key, kind: 'CALL', date, lines, detail });
  remember(key, 'CALL', date, lines, detail);
  settle(key, date, lines, []);
  return placed.total;
}

function firstClose() {
  const close = CLOSES[0];
  const members = OWNERS.filter((row) => row.close === 1);
  const key = `close:${close.number}`;
  const commitments = members.map((row) => ({ interest: row.code, amount: row.commitment }));
  const total = members.reduce((sum, row) => sum + row.commitment, 0);
  const called = share(round(total * 0.3), members.map((row) => ({ id: row.code, weight: row.commitment })));
  const lines = members.map((row) => ({ interest: row.code, amount: called.get(row.code) || 0 }));
  const closeDetail = { number: close.number, label: close.label, commitmentAfter: total };
  const list = [
    { kind: 'COMMITMENT', lines: commitments, detail: { note: 'First close' } },
    { kind: 'CALL', lines, detail: { purpose: 'Initial call', note: 'First close' } },
  ];
  steps.push({ rpc: 'close', key, date: close.date, events: list, detail: closeDetail });
  list.forEach((event, index) => remember(`${key}:${index + 1}`, event.kind as CapitalEventRead['kind'], close.date, event.lines, { ...event.detail, closeKey: key, close: closeDetail }));
  settle(key, close.date, lines, []);
}

function laterClose(number: 2 | 3) {
  const close = CLOSES[number - 1];
  const members = OWNERS.filter((row) => row.close === number);
  const story = capitalStory(read(close.date))!;
  const worked = investorClose({
    date: close.date, rate: EQUALISATION_RATE, interestTo: 'EARLIER_OWNERS', feeCatchUp: true,
    owners: story.interests.filter((row) => row.status === 'ACTIVE').map((row) => ({ code: row.code, owner: row.owner, commitment: row.commitment, calledInside: row.calledInside, feeRate: row.feeRate })),
    admissions: members.map((row) => ({ interest: row.code, amount: row.commitment })),
    calls: story.calls, firstClose: story.firstClose,
  });
  if (!worked.canBook) throw new Error(`Close ${number} cannot be booked: ${worked.problems.join(' ')}`);
  const key = `close:${number}`;
  const closeDetail = { number, label: close.label, rate: worked.rate, interestTo: worked.interestTo, commitmentAfter: worked.totals.commitmentAfter, interest: worked.totals.interest, feeCatchUp: worked.totals.feeCatchUp };
  const list = worked.events.map((event) => ({ kind: event.kind as string, lines: event.lines, detail: event.detail }));
  steps.push({ rpc: 'close', key, date: close.date, events: list, detail: closeDetail });
  list.forEach((event, index) => remember(`${key}:${index + 1}`, event.kind as CapitalEventRead['kind'], close.date, event.lines, { ...event.detail, closeKey: key, close: closeDetail }));
  // What the later owners paid in and the earlier owners were paid back, and the equalisation between them, settle in cash.
  const sum = (kind: string, pick: (event: (typeof list)[number]) => boolean = () => true) => list.filter((event) => event.kind === kind && pick(event)).flatMap((event) => event.lines);
  const calls = sum('CALL');
  const payments = [...sum('DISTRIBUTION')];
  const equalisation = sum('EQUALISATION');
  settle(key, close.date, [...calls, ...equalisation.filter((line) => line.amount > 0)], [...payments, ...equalisation.filter((line) => line.amount < 0).map((line) => ({ interest: line.interest, amount: -line.amount }))]);
  return worked;
}

// 1. The calendar of the fund's capital.
firstClose();
ordinaryCall('2025-10-20', 50_000_000, 'Capital call 2');
laterClose(2);
ordinaryCall('2025-11-18', 90_000_000, 'Capital call 3');
laterClose(3);
// 2. The last call brings the owners' net capital to the fund's opening net assets.
const now = capitalStory(read('2025-12-31'))!;
const last = round(OPENING_NET_ASSETS - now.totals.netContributed);
if (!(last > 0)) throw new Error(`The owners already hold ${now.totals.netContributed}, more than the opening net assets.`);
ordinaryCall('2025-12-17', last, 'Capital call 4');

const final = capitalStory(read('2025-12-31'))!;
if (round(final.totals.netContributed) !== OPENING_NET_ASSETS) throw new Error(`Net capital is ${final.totals.netContributed}, not ${OPENING_NET_ASSETS}.`);
if (final.flags.length) console.warn('Flags on the final state:\n  ' + final.flags.join('\n  '));

// 3. The seed.
const json = (value: unknown) => `$j$${JSON.stringify(value)}$j$::jsonb`;
const out: string[] = [];
out.push(`-- Sample data: Halyard Senior Credit Fund II's investors in three closes, for Fund > Waterfall and
-- Fund > Investor waterfall. GENERATED by scripts/seed-gen/halyard-investor-closes.ts: change that, not this.
--
-- What it adds to HSCF2-FUND:
--   * Four classes: founder and ordinary limited partners (both pay carry), the general partner's own
--     commitment (no fee, no carry) and the carried interest class (receives carry).
--   * Twelve owners from the HSCF2-INV records, and the carry vehicle, in three closes: ${CLOSES.map((row) => `${row.label} ${row.date}`).join(', ')}.
--     The second and third closes rebalance contributions to the new commitments, pay equalisation
--     interest from the later owners to the earlier ones (${EQUALISATION_RATE * 100}% a year) and call the fee catch-up.
--   * Four capital calls, each with its cash receipt; the calls total ${round(final.totals.called).toLocaleString('en-US', { minimumFractionDigits: 2 })} and the owners' net capital is
--     ${OPENING_NET_ASSETS.toLocaleString('en-US', { minimumFractionDigits: 2 })}, the fund's net assets on 2026-01-01, so the capital accounts tie to the ledger.
--   * The carry terms: 20% carry, 8% preferred return compounded, a full catch-up (a European waterfall).
--
-- Capital stays the owners' record only (the fund's CAPITAL part is Off), so nothing posts to the ledger.
-- The classes, interests and events are append-only, so this runs once: it does nothing when the fund
-- already has capital events. It acts as an administrator of the fund's client.
-- Needs 20270110160000, 20270110170000 and 20270110180000.

DO $$
DECLARE
    v_book UUID;
    v_client UUID;
    v_user UUID;
BEGIN
    SELECT id, client_id INTO v_book, v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND' AND domain_code = 'FUND' LIMIT 1;
    IF v_book IS NULL THEN
        RAISE NOTICE 'Skipping the Halyard investor closes seed: no HSCF2-FUND';
        RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.capital_events WHERE book_id = v_book) OR EXISTS (SELECT 1 FROM accounting.fund_classes WHERE book_id = v_book) THEN
        RAISE NOTICE 'Skipping the Halyard investor closes seed: the fund already has classes or capital events';
        RETURN;
    END IF;
    SELECT cu.user_id INTO v_user
    FROM tenancy.client_users cu
    JOIN tenancy.user_roles ur ON ur.client_id = cu.client_id AND ur.user_id = cu.user_id
    JOIN tenancy.roles r ON r.id = ur.role_id AND r.role_code = 'CLIENT_ADMIN'
    WHERE cu.client_id = v_client AND cu.is_active
    ORDER BY cu.user_id LIMIT 1;
    IF v_user IS NULL THEN
        RAISE NOTICE 'Skipping the Halyard investor closes seed: the fund''s client has no administrator to act as';
        RETURN;
    END IF;
    PERFORM set_config('request.jwt.claim.sub', v_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
`);
for (const row of CLASSES) out.push(`    PERFORM public.accounting_set_fund_class(v_book, ${json({ code: row.code, name: row.name, measure: 'CAPITAL', feeRate: row.feeRate, feeBase: row.feeBase, carry: row.carry })});`);
out.push('');
for (const row of [...OWNERS, CARRY_OWNER]) {
  const first = CLOSES[row.close - 1].date;
  const base = json({ code: row.code, ownerName: row.name, ownerKind: row.kind, classCode: row.cls, admittedOn: row.code === 'GPCARRY' ? null : first });
  out.push(row.entity
    ? `    PERFORM public.accounting_set_interest(v_book, ${base} || jsonb_build_object('ownerId', (SELECT id FROM entity_instances.master_entities WHERE entity_code = '${row.entity}' AND client_id = v_client LIMIT 1)));`
    : `    PERFORM public.accounting_set_interest(v_book, ${base});`);
}
out.push('');
out.push(`    PERFORM public.accounting_set_carry_terms(v_book, ${json({ carryRate: 0.2, preferredRate: 0.08, compounding: 'COMPOUND', catchUpShare: 1, note: 'Whole-fund (European) waterfall: capital back, 8% preferred return compounded annually, a full catch-up, then 80/20.' })});`);
out.push('');
for (const step of steps) {
  if (step.rpc === 'close') out.push(`    PERFORM public.accounting_post_investor_close(v_book, DATE '${step.date}', ${json(step.events)}, ${json(step.detail)}, '${step.key}');`);
  else out.push(`    PERFORM public.accounting_post_capital_event(v_book, '${step.kind}', DATE '${step.date}', ${json(step.lines)}, ${json(step.detail)}, '${step.key}');`);
}
out.push(`END $$;`);
out.push('');
const file = join(__dirname, '..', '..', 'supabase', 'seed', 'halyard_investors_and_closes.sql');
writeFileSync(file, out.join('\n'));

const money = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
console.log(`Wrote ${file}`);
console.log(`Commitments ${money(final.totals.commitment)}, called ${money(final.totals.called)}, distributed ${money(final.totals.distributed)}, net capital ${money(final.totals.netContributed)}, unfunded ${money(final.totals.unfunded)}`);
for (const row of final.interests) console.log(`${row.code.padEnd(10)} ${row.className.padEnd(28)} commitment ${money(row.commitment).padStart(15)}  called ${money(row.called).padStart(15)}  distributed ${money(row.distributed).padStart(14)}  net ${money(row.netContributed).padStart(15)}  eq owed ${money(row.equalisationOwed)} due ${money(row.equalisationDue)}`);
console.log(`${steps.length} steps; receivable/payable flags: ${final.interests.filter((row) => row.receivable !== 0 || row.payable !== 0).length}`);
