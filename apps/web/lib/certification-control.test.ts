import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { certifyHeldBy, ruleSummary, savedVersions, type CertificationChange, type CertificationRule } from './certification-control';
import type { Certification } from './certification';

const rule = (over: Partial<CertificationRule> = {}): CertificationRule => ({
  secondPerson: false, requiredToProceed: false, setBy: null, setAt: null, canSet: false,
  lastChangedBy: null, lastChangedAt: null, lastChangedByCaller: false, ...over,
});
const change = (id: string, at: string, by: string, figures: Record<string, number>): CertificationChange => ({
  id, changedAt: at, changedBy: by,
  figures: Object.fromEntries(Object.entries(figures).map(([key, value]) => [key, { label: key, value }])),
});
const certification = (version: number, at: string): Certification => ({
  id: `c${version}`, processCode: 'P', subjectEntityId: 's', periodEnd: null, asOfDate: '2026-12-01', knowledgeAt: at,
  figures: {}, fingerprint: '', note: null, certifiedBy: 'Sam', certifiedAt: at, version, supersedesId: null, dependsOn: [],
  revokedAt: null, revokedBy: null, revokeReason: null,
});

describe('certifyHeldBy', () => {
  it('holds only the person who saved last, and only when a second person is asked for', () => {
    assert.match(String(certifyHeldBy(rule({ secondPerson: true, lastChangedByCaller: true }))), /second person/);
    assert.equal(certifyHeldBy(rule({ secondPerson: true, lastChangedByCaller: false })), null);
    assert.equal(certifyHeldBy(rule({ secondPerson: false, lastChangedByCaller: true })), null);
    assert.equal(certifyHeldBy(null), null);
  });
});

describe('savedVersions', () => {
  const changes = [
    change('b', '2026-12-02T10:00:00.000Z', 'Pat', { allocated: 12, 'fund:1': 7, 'fund:2': 5 }),
    change('a', '2026-12-01T10:00:00.000Z', 'Pat', { allocated: 10, 'fund:1': 10 }),
    change('c', '2026-12-03T10:00:00.000Z', 'Lee', { allocated: 12, 'fund:1': 7, 'fund:2': 5 }),
  ];
  const versions = savedVersions(changes, [certification(1, '2026-12-02T15:00:00.000Z'), certification(2, '2026-12-04T09:00:00.000Z')]);

  it('numbers from the first save and lists newest first', () => {
    assert.deepEqual(versions.map((item) => [item.number, item.id]), [[3, 'c'], [2, 'b'], [1, 'a']]);
    assert.equal(versions[2].first, true);
  });
  it('says what each save changed from the one before, a new figure included', () => {
    assert.deepEqual(versions[1].moved, [
      { key: 'allocated', label: 'allocated', before: 10, after: 12 },
      { key: 'fund:1', label: 'fund:1', before: 10, after: 7 },
      { key: 'fund:2', label: 'fund:2', before: null, after: 5 },
    ]);
    assert.deepEqual(versions[0].moved, []);
    assert.deepEqual(versions[2].moved, []);
  });
  it('ties a certification to the last save before it', () => {
    assert.deepEqual(versions.map((item) => item.certifiedAs), [2, 1, null]);
  });
});

describe('ruleSummary', () => {
  it('says both parts and who saved last', () => {
    const text = ruleSummary(rule({ secondPerson: true, requiredToProceed: true, lastChangedBy: 'Pat', lastChangedAt: '2026-12-02T10:00:00.000Z' }), 'confirming the allocation');
    assert.ok(text.includes('A second person must certify.'));
    assert.ok(text.includes('A certification is needed before confirming the allocation.'));
    assert.ok(text.includes('by Pat'));
  });
  it('says when nothing is asked', () => {
    assert.equal(ruleSummary(rule(), 'confirming the allocation'), 'The person who saved it may certify. No certification is needed before confirming the allocation.');
  });
});
