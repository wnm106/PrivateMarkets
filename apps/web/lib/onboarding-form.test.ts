import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOWS } from '@tapestrai/graphql/src/lib/onboarding/flows';
import { blankFlow, blankRecord, replaceRecord, toInput } from './onboarding-form';

test('a new deal starts with its company to pick and one tranche ranked 1', () => {
  const deal = blankFlow(FLOWS.DEAL.root);
  assert.equal(deal.children.issuer[0].mode, 'PICK');
  assert.equal(deal.children.tranche.length, 1);
  assert.equal(deal.children.tranche[0].attributes.TRANCHE_RANK, '1');
  assert.equal(deal.children.facility, undefined);
});

test('a picked record is sent as its id, a new one with what was typed', () => {
  const security = blankFlow(FLOWS.SECURITY.root);
  const issuer = { ...security.children.issuer[0], existingId: 'issuer-1', name: 'kept but not sent' };
  const next = replaceRecord({ ...security, name: ' Osprey TL ', attributes: { CURRENCY: 'USD', CUSIP: ' ' } }, issuer.key, issuer);
  assert.deepEqual(toInput(next), { name: 'Osprey TL', code: null, template: null, attributes: { CURRENCY: 'USD' }, children: { issuer: [{ existingId: 'issuer-1' }] } });
  assert.deepEqual(toInput({ ...issuer, mode: 'NEW', existingId: '' }).name, 'kept but not sent');
});

test('a blank pick sends nothing', () => {
  assert.deepEqual(toInput(blankRecord(FLOWS.SECURITY.root.children![0])), {});
});
