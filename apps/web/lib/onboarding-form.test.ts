import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOWS } from '@tapestrai/graphql/src/lib/onboarding/flows';
import { blankFlow, blankRecord, fromInput, hasAnything, replaceRecord, toInput } from './onboarding-form';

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

test('a kept input comes back as the form: picked On file, made earlier by id, rows in order', () => {
  const form = fromInput(FLOWS.DEAL.root, {
    id: 'deal-1', name: 'Osprey refi', attributes: { DEAL_STAGE: 'IC' },
    children: { issuer: [{ existingId: 'issuer-1' }], tranche: [{ id: 'tranche-1', attributes: { TRANCHE_SIZE: '5000000' }, children: { security: [{ name: 'Osprey TL', attributes: {} }] } }] },
  });
  assert.equal(form.id, 'deal-1');
  assert.equal(form.children.issuer[0].mode, 'PICK');
  assert.equal(form.children.issuer[0].existingId, 'issuer-1');
  assert.equal(form.children.sponsor[0].mode, 'PICK');
  assert.equal(form.children.tranche[0].id, 'tranche-1');
  assert.equal(form.children.tranche[0].children.security[0].mode, 'NEW');
  assert.equal(form.children.tranche[0].children.security[0].name, 'Osprey TL');
  // A record made earlier is sent by its id with its fields; its name and code stay on file.
  assert.deepEqual(toInput(form).id, 'deal-1');
  assert.equal(toInput(form).name, undefined);
  assert.deepEqual(toInput(form).attributes, { DEAL_STAGE: 'IC' });
  assert.equal(hasAnything(blankFlow(FLOWS.SECURITY.root)), false);
  assert.equal(hasAnything(form), true);
});
