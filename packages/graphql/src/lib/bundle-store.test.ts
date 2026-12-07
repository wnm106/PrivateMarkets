import { describe, expect, it } from 'vitest';
import {
  addRecord,
  bundleBlockers,
  draftCode,
  friendlyBundleError,
  linkProblem,
  mapConflicts,
  mapDraft,
  promoteBundle,
  requiredParentGaps,
  setValue,
  type BundleDraft,
} from './bundle-store';
import { fakeSupabase, type FakeCall, type FakeHandler } from '../testing/fake-supabase';

const BATCH = 'b0000000-0000-0000-0000-000000000001';
const CLIENT = 'c0000000-0000-0000-0000-000000000001';
const LIVE = 'e0000000-0000-0000-0000-000000000001';
const NEW = 'n0000000-0000-0000-0000-000000000001';

/** A draft as entity_instances.bundle_draft answers it. */
function doc(over: { records?: any[]; links?: any[]; values?: any[]; status?: string } = {}) {
  return {
    batch: { id: BATCH, client_id: CLIENT, title: 'Onboard Harbor deal', as_of_date: '2026-12-01', status: over.status || 'STAGED', staged_by: 'u1', expired: false },
    records: over.records ?? [
      { row_id: 'r1', id: LIVE, action: 'MATCH', domain_code: 'ISSUER', entity_code: 'ISS-1', entity_name: 'Harbor Holdings', template_id: null },
      { row_id: 'r2', id: NEW, action: 'CREATE', domain_code: 'DEAL', entity_code: 'DEAL-1', entity_name: 'Harbor Term Loan', template_id: 't1' },
    ],
    links: over.links ?? [],
    values: over.values ?? [],
  };
}

/** A fake client that answers the draft read and edit, and the calls a test names. */
function client(draft: any, more: FakeHandler = () => undefined) {
  return fakeSupabase((call) => more(call) ?? (call.fn === 'bundle_draft' || call.fn === 'bundle_edit' ? { data: draft } : undefined));
}

const edits = (calls: FakeCall[]) => calls.filter((call) => call.fn === 'bundle_edit').flatMap((call) => (call.payload as any).p_ops);

describe('mapDraft', () => {
  it('names new and live records, links and values in the app\'s words', () => {
    const draft = mapDraft(doc({
      links: [{ row_id: 'l1', relationship_code: 'ISSUER_DEAL', parent_id: LIVE, child_id: NEW, is_primary: true, valid_from: '2026-12-01', valid_to: '9999-12-31' }],
      values: [
        { row_id: 'v1', record_id: NEW, existing: false, attribute_id: 'a1', attribute_code: 'DEAL_STAGE', source_id: 's1', valid_from: '2026-12-01', valid_to: null, action: 'INSERT', text: 'SOURCING', columns: { golden_value: 'SOURCING' } },
        { row_id: 'v2', record_id: LIVE, existing: true, attribute_id: 'a2', attribute_code: 'SECTOR', source_id: 's1', valid_from: '2026-12-01', valid_to: null, action: 'UPDATE', text: null, columns: null, seen_source_id: 's9', seen_valid_from: '2025-01-01T00:00:00+00:00', seen_text: 'Energy' },
      ],
    }));
    expect(draft).toMatchObject({ id: BATCH, clientId: CLIENT, asOfDate: '2026-12-01', status: 'STAGED' });
    expect(draft.records.map((record) => [record.id, record.isNew])).toEqual([[LIVE, false], [NEW, true]]);
    expect(draft.links[0]).toMatchObject({ relationshipCode: 'ISSUER_DEAL', isPrimary: true, validTo: '9999-12-31' });
    expect(draft.values[0]).toMatchObject({ ends: false, isChange: false, text: 'SOURCING' });
    expect(draft.values[1]).toMatchObject({ ends: true, isChange: true, seenText: 'Energy', seenValidFrom: '2025-01-01' });
  });

  it('reads conflicts with the value seen, the value now and the draft\'s', () => {
    expect(mapConflicts([{ record_id: LIVE, attribute_code: 'SECTOR', valid_from: '2026-12-01', seen: { text: 'Energy', source_id: 's9' }, now: { text: 'Utilities', source_id: 's8', valid_from: '2026-06-01' }, draft: 'Power' }]))
      .toEqual([{ recordId: LIVE, attributeCode: 'SECTOR', validFrom: '2026-12-01', seenText: 'Energy', seenSourceId: 's9', nowText: 'Utilities', nowSourceId: 's8', nowValidFrom: '2026-06-01', draftText: 'Power' }]);
    expect(mapConflicts(null)).toEqual([]);
  });
});

describe('friendlyBundleError', () => {
  it('turns database refusals into what to do', () => {
    expect(friendlyBundleError({ code: 'P0002', message: 'Draft not found' }, '').code).toBe('NOT_FOUND');
    expect(friendlyBundleError({ code: '42501', message: 'new row violates row-level security policy' }, '').message).toMatch(/may not write/);
    expect(friendlyBundleError({ code: '23505', message: 'duplicate key value violates unique constraint "master_entities_client_entity_code_key" (entity_code)' }, '').message).toMatch(/Change its code/);
    expect(friendlyBundleError({ code: '40001', message: '1 value changed' }, '')).toMatchObject({ code: 'CONFLICT', message: '1 value changed' });
    expect(friendlyBundleError(null, 'fallback')).toMatchObject({ code: 'DATABASE_ERROR', message: 'fallback' });
  });
});

describe('draftCode', () => {
  it('starts with the entity type and differs by time', () => {
    expect(draftCode('FUND', 1_000_000, 0)).toMatch(/^FUN-[0-9A-Z]+00$/);
    expect(draftCode('FUND', 1_000_000, 0)).not.toBe(draftCode('FUND', 2_000_000, 0));
    expect(draftCode('--', 1, 0)).toMatch(/^REC-/);
    expect(draftCode('DEAL_TRANCHE', 1, 0)).toMatch(/^DT-/);
  });
});

describe('linkProblem', () => {
  const type = { relationship_code: 'FUND_CHILD', parent_domain_code: 'FUND', child_domain_code: 'FUND_VEHICLE' };
  it('accepts the types the relationship joins', () => {
    expect(linkProblem(type, 'FUND', 'FUND_VEHICLE')).toBeNull();
  });
  it('names the record of the wrong type', () => {
    expect(linkProblem(type, 'DEAL', 'FUND_VEHICLE')).toMatch(/first record is a DEAL/);
    expect(linkProblem(type, 'FUND', 'DEAL')).toMatch(/second record is a DEAL/);
    expect(linkProblem(type, undefined, 'FUND_VEHICLE')).toMatch(/not found/);
    expect(linkProblem({ relationship_code: 'DEAL_ISSUER', parent_domain_code: 'DEAL', child_domain_code: 'ISSUER' }, 'DEAL_TRANCHE', 'ISSUER'))
      .toBe('DEAL_ISSUER links a DEAL to an ISSUER; the first record is a DEAL_TRANCHE.');
  });
});

describe('addRecord', () => {
  it('stages a new record with the id it will be created with and a code made for it', async () => {
    const db = client(doc());
    const { recordId } = await addRecord(db.client, BATCH, { domainCode: 'fund', entityName: ' Harbor Fund II ' }, () => 'new-id');
    expect(recordId).toBe('new-id');
    const [op] = edits(db.calls);
    expect(op).toMatchObject({ op: 'put_record', id: 'new-id', action: 'CREATE', domain_code: 'FUND', entity_name: 'Harbor Fund II' });
    expect(op.entity_code).toMatch(/^FUN-/);
  });

  it('refuses a code another record has, in the draft or live, and stages nothing', async () => {
    const inDraft = client(doc());
    await expect(addRecord(inDraft.client, BATCH, { domainCode: 'DEAL', entityName: 'x', entityCode: 'DEAL-1' })).rejects.toMatchObject({ code: 'DUPLICATE' });
    const live = client(doc(), (call) => (call.table === 'entity_master' ? { data: [{ entity_id: 'other' }] } : undefined));
    await expect(addRecord(live.client, BATCH, { domainCode: 'DEAL', entityName: 'x', entityCode: 'DEAL-9' })).rejects.toMatchObject({ code: 'DUPLICATE' });
    expect(edits([...inDraft.calls, ...live.calls])).toEqual([]);
  });
});

describe('setValue', () => {
  const lookups: FakeHandler = (call) => {
    if (call.table === 'attribute_register') return { data: { id: 'a-sector', attribute_code: 'SECTOR', domain_code: 'ISSUER', is_editable: true } };
    if (call.table === 'source_registry') return { data: { id: 's-manual', precedence_rank: 90 } };
    if (call.fn === 'winning_attribute_values') return { data: [{ source_id: 's-vendor', valid_from: '2025-01-01', golden_value: 'Energy' }] };
    return undefined;
  };

  it('keeps the value the person sees on a live record, so a later change is caught', async () => {
    const db = client(doc(), lookups);
    await setValue(db.client, BATCH, { recordId: LIVE, attributeCode: 'sector', value: 'Power' });
    const winning = db.calls.find((call) => call.fn === 'winning_attribute_values')!;
    expect(winning.payload).toMatchObject({ p_entity_ids: [LIVE], p_attribute_ids: ['a-sector'], p_as_of: '2026-12-01', p_require_text: false });
    expect(edits(db.calls)).toEqual([expect.objectContaining({
      op: 'put_value', record_id: LIVE, attribute_id: 'a-sector', source_id: 's-manual', valid_from: '2026-12-01', text: 'Power',
      columns: { golden_value: 'Power', golden_value_numeric: null, precedence_rank: 1, is_manual_override: true },
      seen_source_id: 's-vendor', seen_valid_from: '2025-01-01', seen_text: 'Energy',
    })]);
  });

  it('reads no live value for a new record, and an empty value takes it back out', async () => {
    const db = client(doc(), lookups);
    await setValue(db.client, BATCH, { recordId: NEW, attributeCode: 'SECTOR', value: '  ' });
    expect(db.calls.some((call) => call.fn === 'winning_attribute_values')).toBe(false);
    expect(edits(db.calls)).toEqual([{ op: 'remove_value', record_id: NEW, attribute_id: 'a-sector' }]);
  });

  it('ends a live record\'s value when it is emptied', async () => {
    const db = client(doc(), lookups);
    await setValue(db.client, BATCH, { recordId: LIVE, attributeCode: 'SECTOR', value: '', validFrom: '2026-12-15' });
    expect(edits(db.calls)[0]).toMatchObject({ op: 'put_value', columns: null, text: null, valid_from: '2026-12-15', seen_text: 'Energy' });
  });

  it('refuses a figure the platform works out, and a record not in the draft', async () => {
    const calculated = client(doc(), (call) => (call.table === 'attribute_register' ? { data: { id: 'a', attribute_code: 'NAV', is_editable: false } } : lookups(call)));
    await expect(setValue(calculated.client, BATCH, { recordId: LIVE, attributeCode: 'NAV', value: '1' })).rejects.toMatchObject({ field: 'attributeCode' });
    await expect(setValue(client(doc(), lookups).client, BATCH, { recordId: 'elsewhere', attributeCode: 'SECTOR', value: '1' })).rejects.toMatchObject({ field: 'recordId' });
  });
});

describe('requiredParentGaps', () => {
  const rules: FakeHandler = (call) => (call.table === 'relationship_types'
    ? { data: [{ relationship_code: 'ISSUER_DEAL_REQ', parent_domain_code: 'DEAL', child_domain_code: 'ISSUER', is_required: true }] }
    : undefined);
  const draftWith = (links: any[]) => mapDraft(doc({ links }));

  it('names a new record with no link to the parent its type needs', async () => {
    const db = client(doc(), rules);
    expect(await requiredParentGaps(db.client, draftWith([]))).toEqual([expect.stringMatching(/^Harbor Term Loan: A Deal needs an Issuer/)]);
  });

  it('counts a link to a record in the draft, on either side', async () => {
    const db = client(doc(), rules);
    const linked = [{ row_id: 'l', relationship_code: 'ISSUER_DEAL', parent_id: LIVE, child_id: NEW, is_primary: false, valid_from: '2026-12-01', valid_to: '9999-12-31' }];
    expect(await requiredParentGaps(db.client, draftWith(linked))).toEqual([]);
    expect(db.calls.some((call) => call.table === 'entity_master')).toBe(false);
  });
});

describe('bundleBlockers', () => {
  const draft = mapDraft(doc());
  const quality = (blocking: number) => ({ summary: { blocking } } as any);

  it('lists every reason, and a reason given lifts only the quality block', () => {
    const reasons = bundleBlockers({ draft, conflicts: [{} as any], parentGaps: ['Harbor Term Loan: needs an issuer'], quality: quality(2) });
    expect(reasons).toEqual([
      expect.stringMatching(/^1 value changed since you set it/),
      'Harbor Term Loan: needs an issuer',
      expect.stringMatching(/^2 critical checks fail because of this draft/),
    ]);
    expect(bundleBlockers({ draft, conflicts: [], parentGaps: [], quality: quality(2), overrideReason: 'Vendor data is late' })).toEqual([]);
  });

  it('refuses an empty draft and one no longer staged', () => {
    const empty: BundleDraft = { ...draft, records: [] };
    expect(bundleBlockers({ draft: empty, conflicts: [], parentGaps: [], quality: null })).toEqual(['The draft has no records yet.']);
    expect(bundleBlockers({ draft: { ...draft, status: 'PROMOTED' }, conflicts: [], parentGaps: [], quality: null })).toEqual([expect.stringMatching(/This draft is promoted/)]);
  });
});

describe('promoteBundle', () => {
  const clean: FakeHandler = (call) => {
    if (call.fn === 'bundle_conflicts') return { data: [] };
    if (call.table === 'relationship_types') return { data: [] };
    if (call.fn === 'load_batch_quality') return { data: { batchId: BATCH, asOf: '2026-12-01', recordCount: 2, ruleCount: 0, lastRecordId: null, summary: { newFailures: 0, existingFailures: 0, cleared: 0, missingRequired: 0, blocking: 0, outranked: 0 }, failures: [], cleared: [], missing: [], outranked: [] } };
    if (call.fn === 'bundle_promote') return { data: { recordsCreated: 1, linksAdded: 1, valuesWritten: 2, valuesEnded: 0 } };
    return undefined;
  };

  it('writes nothing while a check fails', async () => {
    const db = client(doc(), (call) => (call.fn === 'bundle_conflicts' ? { data: [{ record_id: LIVE, attribute_code: 'SECTOR' }] } : clean(call)));
    await expect(promoteBundle(db.client, BATCH)).rejects.toMatchObject({ code: 'BLOCKED', message: expect.stringMatching(/changed since you set it/) });
    expect(db.calls.some((call) => call.fn === 'bundle_promote')).toBe(false);
  });

  it('promotes once every check passes, and reports what it wrote', async () => {
    const db = client(doc(), clean);
    const { outcome } = await promoteBundle(db.client, BATCH);
    expect(outcome).toEqual({ recordsCreated: 1, linksAdded: 1, valuesWritten: 2, valuesEnded: 0, notes: [] });
    const order = db.calls.map((call) => call.fn).filter(Boolean);
    expect(order.indexOf('load_batch_quality')).toBeLessThan(order.indexOf('bundle_promote'));
  });

  it('says what the database refused, in words to act on', async () => {
    const db = client(doc(), (call) => (call.fn === 'bundle_promote' ? { error: { code: '42501', message: 'new row violates row-level security policy' } } : clean(call)));
    await expect(promoteBundle(db.client, BATCH)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
