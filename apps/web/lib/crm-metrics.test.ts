import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  attentionQueue, cadenceView, clusterRecords, collapseThreads, companyStory, coverageHeadline, coveragePct, daysSinceTouch,
  detectSignals, lensesOf, missingSeats, nextActions, parentKey, peopleTouched, placeholderStem, raiseTotals, sinceTone,
  singleThreaded, stageInfos, stagedSuggestion, suggestTag, tieredOnCadence, touchesByMonth, type PersonAtCompany, type Seat,
} from '@surfaces/crm/src/lib/metrics';

const AS_OF = '2026-12-16';
const ago = (days: number) => {
  const d = new Date(`${AS_OF}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

describe('cadence', () => {
  it('days since touch is whole days to the As Of date, null with no touch', () => {
    assert.equal(daysSinceTouch(ago(144), AS_OF), 144);
    assert.equal(daysSinceTouch(`${ago(3)}T22:15:00Z`, AS_OF), 3);
    assert.equal(daysSinceTouch(null, AS_OF), null);
  });

  it('scenario 1: a tier 1 company touched 144 days ago is 114 days past a 30-day cadence', () => {
    const c = cadenceView({ tierCadence: 30, reference: false, lastTouch: ago(144), asOf: AS_OF });
    assert.equal(c.scored, true);
    assert.equal(c.daysPast, 114);
    assert.equal(c.pastCadence, true);
    assert.equal(c.dueSoon, false);
    // Logging a touch today resets the clock.
    const after = cadenceView({ tierCadence: 30, reference: false, lastTouch: AS_OF, asOf: AS_OF });
    assert.equal(after.pastCadence, false);
    assert.equal(after.daysPast, -30);
  });

  it('scenario 2: an untiered company is never past cadence, and awaits a tier', () => {
    const never = cadenceView({ tierCadence: null, reference: false, lastTouch: null, asOf: AS_OF });
    assert.equal(never.scored, false);
    assert.equal(never.pastCadence, false);
    assert.equal(never.awaitingTier, true);
    assert.equal(never.neverContacted, true);
    assert.equal(never.cadence, 180);
    const old = cadenceView({ tierCadence: null, reference: false, lastTouch: ago(400), asOf: AS_OF });
    assert.equal(old.pastCadence, false);
    assert.equal(old.daysPast, null);
    // Setting a tier moves a touched company into scoring.
    assert.equal(cadenceView({ tierCadence: 120, reference: false, lastTouch: ago(400), asOf: AS_OF }).pastCadence, true);
  });

  it('reference data and do not contact are never scored and never await a tier', () => {
    const ref = cadenceView({ tierCadence: 30, reference: true, lastTouch: ago(400), asOf: AS_OF });
    assert.equal(ref.scored, false);
    assert.equal(ref.pastCadence, false);
    assert.equal(ref.awaitingTier, false);
    const dnc = cadenceView({ tierCadence: 30, reference: false, excluded: true, lastTouch: ago(400), asOf: AS_OF });
    assert.equal(dnc.pastCadence, false);
    assert.equal(dnc.awaitingTier, false);
  });

  it('due soon is within 14 days of the cadence, not past it', () => {
    assert.equal(cadenceView({ tierCadence: 60, reference: false, lastTouch: ago(46), asOf: AS_OF }).dueSoon, true);
    assert.equal(cadenceView({ tierCadence: 60, reference: false, lastTouch: ago(45), asOf: AS_OF }).dueSoon, false);
    assert.equal(cadenceView({ tierCadence: 60, reference: false, lastTouch: ago(60), asOf: AS_OF }).dueSoon, true);
    assert.equal(cadenceView({ tierCadence: 60, reference: false, lastTouch: ago(61), asOf: AS_OF }).dueSoon, false);
    // A tiered company never touched is neither due nor past.
    assert.equal(cadenceView({ tierCadence: 60, reference: false, lastTouch: null, asOf: AS_OF }).dueSoon, false);
  });

  it('Contact Every overrides the tier days', () => {
    const c = cadenceView({ tierCadence: 30, ownCadence: 45, reference: false, lastTouch: ago(40), asOf: AS_OF });
    assert.equal(c.cadence, 45);
    assert.equal(c.pastCadence, false);
  });

  it('since chips: green to 30, amber to 90, red over, grey for never', () => {
    assert.equal(sinceTone(30), 'ok');
    assert.equal(sinceTone(31), 'warn');
    assert.equal(sinceTone(90), 'warn');
    assert.equal(sinceTone(91), 'bad');
    assert.equal(sinceTone(null), 'never');
  });
});

describe('lenses', () => {
  it('a company is under each lens its roles give, plus any set by hand; none means reference data', () => {
    const lensOf = new Map([['SPONSOR', 'SPONSORS'], ['LENDER', 'LENDERS'], ['CAPITAL_MARKETS', 'LENDERS']]);
    assert.deepEqual(lensesOf(['SPONSOR', 'LENDER', 'CAPITAL_MARKETS'], lensOf), ['SPONSORS', 'LENDERS']);
    assert.deepEqual(lensesOf(['BORROWER'], lensOf), []);
    assert.deepEqual(lensesOf(['BORROWER'], lensOf, ['DEAL_SOURCES']), ['DEAL_SOURCES']);
  });
});

describe('people and seats', () => {
  const seats: Seat[] = [
    { code: 'FINANCE', label: 'Finance (CFO)', roles: ['FINANCE'], words: ['CFO', 'Chief Financial Officer', 'Finance'] },
    { code: 'OPERATIONS', label: 'Operations', roles: ['OPERATIONS'], words: ['COO', 'Operations'] },
    { code: 'LEGAL', label: 'Legal or compliance', roles: ['LEGAL'], words: ['Legal', 'Compliance', 'General Counsel'] },
    { code: 'EXECUTIVE', label: 'Executive', roles: ['EXECUTIVE', 'PRINCIPAL'], words: ['CEO', 'President'] },
  ];
  const person = (id: string, role: string | null, title: string | null, lastTouch: string | null, active = true): PersonAtCompany => ({ id, role, title, lastTouch, active });

  it('people touched counts active people touched in 90 days, of active people', () => {
    const people = [person('a', null, null, ago(10)), person('b', null, null, ago(91)), person('c', null, null, null), person('d', null, null, ago(5), false)];
    assert.deepEqual(peopleTouched(people, AS_OF), { touched: 1, of: 3, ids: ['a'] });
  });

  it('single threaded is a scored company with exactly one person touched', () => {
    assert.equal(singleThreaded(true, 1), true);
    assert.equal(singleThreaded(true, 2), false);
    assert.equal(singleThreaded(false, 1), false);
  });

  it('a seat is filled by role, or by a word in the title, by an active person only', () => {
    const people = [
      person('a', 'DEAL_LEAD', 'Chief Financial Officer', null),
      person('b', 'OPERATIONS', 'Director', null),
      person('c', 'LEGAL', 'General Counsel', null, false),
    ];
    assert.deepEqual(missingSeats(people, seats).map((s) => s.code), ['LEGAL', 'EXECUTIVE']);
  });

  it('scenario 4: a company with no finance contact has the CFO seat open until one is added', () => {
    const before = [person('a', 'EXECUTIVE', 'CEO', null)];
    assert.ok(missingSeats(before, seats).some((s) => s.code === 'FINANCE'));
    const after = [...before, person('b', 'FINANCE', 'Chief Financial Officer', null)];
    assert.ok(!missingSeats(after, seats).some((s) => s.code === 'FINANCE'));
  });

  it('a title word matches as a whole word', () => {
    // "Treasurer's office" holds no seat word; "Officer" is not "CFO".
    assert.deepEqual(missingSeats([person('a', null, 'Loan Officer', null)], seats.slice(0, 1)).map((s) => s.code), ['FINANCE']);
  });
});

describe('totals and the attention queue', () => {
  const view = (tier: number | null, last: string | null, reference = false) => cadenceView({ tierCadence: tier, reference, lastTouch: last, asOf: AS_OF });

  it('tiered and on cadence, and coverage over a set', () => {
    const rows = [
      { cadence: view(30, ago(144)), touched90: false },
      { cadence: view(60, ago(217)), touched90: false },
      { cadence: view(120, ago(10)), touched90: true },
      { cadence: view(null, null), touched90: false },
    ];
    assert.deepEqual(tieredOnCadence(rows), { onCadence: 1, tiered: 3 });
    assert.equal(coveragePct(rows), 0.25);
    assert.equal(coveragePct([]), null);
  });

  it('ranks past cadence first, then tier, then days past; signals and live deals after; reference and never-contacted out', () => {
    const rows = [
      { id: 'signal', cadence: view(null, ago(4)), reference: false, tierRank: null, exposure: null, openSignals: 1, liveDeals: 0 },
      { id: 'norvik', cadence: view(120, ago(277)), reference: false, tierRank: 3, exposure: 25, openSignals: 0, liveDeals: 0 },
      { id: 'dunmore', cadence: view(60, ago(217)), reference: false, tierRank: 2, exposure: 40, openSignals: 0, liveDeals: 0 },
      { id: 'atlas', cadence: view(30, ago(144)), reference: false, tierRank: 1, exposure: 85, openSignals: 0, liveDeals: 0 },
      { id: 'deal', cadence: view(null, ago(4)), reference: false, tierRank: null, exposure: null, openSignals: 0, liveDeals: 1 },
      { id: 'borrower', cadence: view(30, ago(400), true), reference: true, tierRank: 1, exposure: null, openSignals: 2, liveDeals: 1 },
      { id: 'never', cadence: view(null, null), reference: false, tierRank: null, exposure: null, openSignals: 1, liveDeals: 0 },
      { id: 'current', cadence: view(30, ago(2)), reference: false, tierRank: 1, exposure: null, openSignals: 0, liveDeals: 0 },
    ];
    const queue = attentionQueue(rows);
    assert.deepEqual(queue.map((r) => r.id), ['atlas', 'dunmore', 'norvik', 'signal', 'deal']);
    assert.deepEqual(queue[0].reasons, ['PAST_CADENCE']);
  });
});

describe('fundraising', () => {
  const stages = stageInfos([
    { code: 'PROSPECT', order: 1, metadata: { probability: 0 } },
    { code: 'CONTACTED', order: 2, metadata: { probability: 0.05 } },
    { code: 'MEETING', order: 3, metadata: { probability: 0.15 } },
    { code: 'DDQ', order: 4, metadata: { probability: 0.3 } },
    { code: 'SOFT_CIRCLE', order: 5, metadata: { probability: 0.6, holds_amount: true } },
    { code: 'COMMITTED', order: 6, metadata: { probability: 0.9, holds_amount: true, committed: true } },
    { code: 'CLOSED', order: 7, metadata: { probability: 1, holds_amount: true, committed: true } },
  ]);
  const fund3 = [
    { stage: 'SOFT_CIRCLE', ask: 40, amount: 40 },
    { stage: 'COMMITTED', ask: 15, amount: 15 },
    { stage: 'MEETING', ask: 10, amount: 0 },
    { stage: 'DDQ', ask: 30, amount: 0 },
    { stage: 'CONTACTED', ask: 50, amount: 0 },
  ];

  it('scenario 6: soft circle 40 and committed 15 is 55 indicated, 37% of 150', () => {
    const t = raiseTotals(fund3, stages, 150, '2027-01-31', AS_OF);
    assert.equal(t.committed, 15);
    assert.equal(t.soft, 40);
    assert.equal(t.indicated, 55);
    assert.equal(Math.round((t.pct ?? 0) * 100), 37);
    assert.equal(t.pipeline, 90);
    assert.equal(t.weighted, 40 * 0.6 + 15 * 0.9 + 10 * 0.15 + 30 * 0.3 + 50 * 0.05);
    assert.equal(t.daysLeft, 46);
    assert.equal(t.gap, 95);
    assert.equal(t.paceNeeded, 95 / (46 / 7));
    assert.deepEqual(t.byStage.find((s) => s.code === 'SOFT_CIRCLE'), { code: 'SOFT_CIRCLE', count: 1, amount: 40 });
  });

  it('scenario 6: committing the soft circle leaves indicated alone and raises weighted; back to contacted drops it', () => {
    const before = raiseTotals(fund3, stages, 150, '2027-01-31', AS_OF);
    const committed = raiseTotals([{ stage: 'COMMITTED', ask: 40, amount: 40 }, ...fund3.slice(1)], stages, 150, '2027-01-31', AS_OF);
    assert.equal(committed.indicated, 55);
    assert.ok(committed.weighted > before.weighted);
    const back = raiseTotals([{ stage: 'CONTACTED', ask: 40, amount: 0 }, ...fund3.slice(1)], stages, 150, '2027-01-31', AS_OF);
    assert.equal(back.indicated, 15);
  });

  it('a raise with no target has no share and no pace', () => {
    const t = raiseTotals(fund3, stages, null, null, AS_OF);
    assert.equal(t.pct, null);
    assert.equal(t.paceNeeded, null);
    assert.equal(t.daysLeft, null);
  });

  it('pace needed uses at least one week', () => {
    assert.equal(raiseTotals([], stages, 100, AS_OF, AS_OF).paceNeeded, 100);
  });
});

describe('activity', () => {
  it('scenario: same subject, kind and day collapse into one row; Re: aside', () => {
    const groups = collapseThreads([
      { id: '1', kind: 'EMAIL', subject: 'Q3 financials', occurredAt: '2026-12-15T10:00:00Z' },
      { id: '2', kind: 'EMAIL', subject: 'RE: Q3 financials', occurredAt: '2026-12-15T15:00:00Z' },
      { id: '3', kind: 'CALL', subject: 'Q3 financials', occurredAt: '2026-12-15T16:00:00Z' },
      { id: '4', kind: 'EMAIL', subject: 'Q3 financials', occurredAt: '2026-12-14T10:00:00Z' },
    ]);
    assert.deepEqual(groups.map((g) => g.items.map((i) => i.id)), [['1', '2'], ['3'], ['4']]);
  });

  it('scenario 5: an untagged email suggests the company\'s open deal first, else its raise', () => {
    const deals = new Map([['ashgrove', ['ashgrove-term-sheet']]]);
    const raises = new Map([['ashgrove', ['fund-3']], ['norvik', ['fund-3']]]);
    assert.deepEqual(suggestTag(['ashgrove'], deals, raises), { kind: 'DEAL', id: 'ashgrove-term-sheet' });
    assert.deepEqual(suggestTag(['norvik'], deals, raises), { kind: 'RAISE', id: 'fund-3' });
    assert.equal(suggestTag(['nobody'], deals, raises), null);
  });

  it('signals are found by their phrases, case aside', () => {
    const types = [{ code: 'CFO_CHANGE', phrases: ['new cfo', 'change in cfo'] }, { code: 'TERM_SHEET', phrases: ['term sheet'] }];
    assert.deepEqual(detectSignals('Noted Change in CFO at a conference', types), ['CFO_CHANGE']);
    assert.deepEqual(detectSignals('Comments on the Term Sheet', types), ['TERM_SHEET']);
    assert.deepEqual(detectSignals('Quarterly catch-up', types), []);
  });

  it('touches by month covers the twelve months to the As Of month', () => {
    const months = touchesByMonth(['2026-12-01', '2026-12-15', '2026-12-20', '2026-01-03', '2025-12-31'], AS_OF);
    assert.equal(months.length, 12);
    assert.equal(months[0].month, '2026-01');
    assert.equal(months[0].count, 1);
    assert.equal(months[11].count, 2);
  });
});

describe('setup clusters', () => {
  it('parent names drop group, holdings, industries, partners and legal suffixes', () => {
    assert.equal(parentKey('Ironbridge Group'), 'ironbridge');
    assert.equal(parentKey('Ironbridge Holdings, LLC'), 'ironbridge');
    assert.equal(parentKey('Ironbridge Industries Inc.'), 'ironbridge');
    assert.equal(parentKey('Atlas Industrial Partners'), 'atlas industrial');
    assert.equal(placeholderStem('Sample Obligor 07'), 'sample obligor');
    assert.equal(placeholderStem('Ironbridge Group'), null);
  });

  it('scenario 8: four Ironbridge records make one cluster; placeholders cluster for exclusion', () => {
    const records = [
      ...['Group', 'Holdings', 'Industries', 'Partners'].map((s, i) => ({ id: `ib${i}`, name: `Ironbridge ${s}` })),
      ...Array.from({ length: 32 }, (_, i) => ({ id: `s${i}`, name: `Sample Obligor ${String(i + 3).padStart(2, '0')}` })),
      { id: 'lone', name: 'Kestrel Aviation' },
    ];
    const { clusters, rest } = clusterRecords(records);
    const ironbridge = clusters.find((c) => c.kind === 'PARENT');
    assert.equal(ironbridge?.label, 'Ironbridge');
    assert.equal(ironbridge?.records.length, 4);
    const placeholders = clusters.find((c) => c.kind === 'PLACEHOLDER');
    assert.equal(placeholders?.records.length, 32);
    assert.equal(placeholders?.range, '03 to 34');
    assert.deepEqual(rest.map((r) => r.id), ['lone']);
  });
});

describe('staged addresses', () => {
  const companyByDomain = new Map([['ashgrove.example', { id: 'ashgrove', name: 'Ashgrove Partners' }]]);
  it('ours by domain or by one of our names; else the company with the domain; else make one', () => {
    assert.equal(stagedSuggestion({ address: 'jt@meridian.example', name: 'J. Tran', internalDomains: ['meridian.example'], teamNames: [], companyByDomain }).kind, 'INTERNAL');
    assert.equal(stagedSuggestion({ address: 'jt@gmail.com', name: 'J. Tran', internalDomains: [], teamNames: ['J. Tran'], companyByDomain }).kind, 'INTERNAL');
    const hit = stagedSuggestion({ address: 'rachel@ashgrove.example', name: 'Rachel Ng', internalDomains: [], teamNames: [], companyByDomain });
    assert.deepEqual(hit.kind === 'COMPANY' ? hit.companyId : null, 'ashgrove');
    assert.equal(stagedSuggestion({ address: 'deals@unknownbank.example', name: null, internalDomains: [], teamNames: [], companyByDomain }).kind, 'CREATE');
  });
});

describe('stories and actions', () => {
  it('scenario 1: the headline names the past-cadence company and the companies awaiting a tier', () => {
    assert.equal(
      coverageHeadline({ top: { name: 'Atlas Credit Partners', tierLabel: 'Tier 1', roleLabel: 'Lender', daysPast: 114 }, awaitingTier: 58, scored: 3, companies: 76 }),
      'Tier 1 lender Atlas Credit Partners is 114 days past cadence, and 58 companies still need a tier.',
    );
    assert.equal(coverageHeadline({ top: null, awaitingTier: 0, scored: 3, companies: 76 }), 'Every tiered relationship is on cadence.');
  });

  it('the company story takes the first template that fits', () => {
    const past = cadenceView({ tierCadence: 30, reference: false, lastTouch: ago(144), asOf: AS_OF });
    assert.equal(companyStory({ name: 'Atlas Credit Partners', cadence: past, peopleTouched: 0, people: 3, signal: null }),
      'Atlas Credit Partners is 114 days past a 30-day cadence, and none of its 3 people has been touched in 90 days.');
    const current = cadenceView({ tierCadence: null, reference: false, lastTouch: ago(4), asOf: AS_OF });
    assert.equal(companyStory({ name: 'Kestrel', cadence: current, peopleTouched: 1, people: 1, signal: 'CFO change noted' }), 'CFO change noted. Last touched 4 days ago.');
    assert.equal(companyStory({ name: 'Kestrel', cadence: current, peopleTouched: 1, people: 1, signal: null }), 'Kestrel is current: last touched 4 days ago.');
    assert.equal(companyStory({ name: 'Brandt', cadence: cadenceView({ tierCadence: null, reference: false, lastTouch: null, asOf: AS_OF }), peopleTouched: 0, people: 0, signal: null }), 'Brandt has never been contacted.');
  });

  it('next best actions come in order and only when they apply', () => {
    const past = cadenceView({ tierCadence: 30, reference: false, lastTouch: ago(144), asOf: AS_OF });
    const seat: Seat = { code: 'LEGAL', label: 'Legal or compliance', roles: ['LEGAL'], words: [] };
    assert.deepEqual(nextActions({ cadence: past, primary: { id: 'p', name: 'Dana Ruiz' }, owner: 'bill@x.example', reference: false, missing: [seat], signals: [] }).map((a) => a.kind), ['CALL', 'SEAT']);
    const untiered = cadenceView({ tierCadence: null, reference: false, lastTouch: ago(4), asOf: AS_OF });
    assert.deepEqual(nextActions({ cadence: untiered, primary: null, owner: null, reference: false, missing: [], signals: [{ interactionId: 'i', signalType: 'CFO_CHANGE', label: 'CFO change' }] }).map((a) => a.kind), ['OWNER', 'TIER', 'SIGNAL']);
    assert.deepEqual(nextActions({ cadence: untiered, primary: null, owner: 'x', reference: true, missing: [], signals: [] }), []);
  });
});
