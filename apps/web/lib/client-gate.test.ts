import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { clearClientGateCache, clientGateAction, needsClient, rememberInClient, wasRecentlyInClient } from './client-gate';

const page = { isPublic: false, isApiOrAsset: false };

describe('needsClient', () => {
  it('holds every app page to a client', () => {
    for (const path of ['/', '/funds', '/s/fund-rec', '/admin/tenancy', '/chat']) assert.equal(needsClient(path, page), true, path);
  });

  it('lets the chooser, sign-in steps, Excel and OAuth pages open first', () => {
    for (const path of ['/choose-client', '/no-access', '/login/mfa', '/auth/callback', '/oauth/consent', '/excel/connect']) {
      assert.equal(needsClient(path, page), false, path);
    }
  });

  it('leaves public pages, data calls and files to their own checks', () => {
    assert.equal(needsClient('/welcome', { isPublic: true, isApiOrAsset: false }), false);
    assert.equal(needsClient('/api/graphql', { isPublic: false, isApiOrAsset: true }), false);
  });

  it('does not mistake a longer path for an exempt one', () => {
    assert.equal(needsClient('/choose-clientele', page), true);
  });
});

describe('clientGateAction', () => {
  it('lets a sign-in that entered a client through', () => {
    assert.deepEqual(clientGateAction([{ client_id: 'a', is_current: false }, { client_id: 'b', is_current: true }]), { kind: 'pass' });
  });

  it('enters the only client without asking', () => {
    assert.deepEqual(clientGateAction([{ client_id: 'a', is_current: false }]), { kind: 'enter', clientId: 'a' });
  });

  it('makes a person with several accounts choose', () => {
    assert.deepEqual(clientGateAction([{ client_id: 'a', is_current: false }, { client_id: 'b', is_current: false }]), { kind: 'choose' });
  });

  it('sends someone with no account to No access', () => {
    assert.deepEqual(clientGateAction([]), { kind: 'no_access' });
  });
});

describe('the in-a-client memory', () => {
  it('remembers a session for a minute', () => {
    clearClientGateCache();
    rememberInClient('k', 1_000);
    assert.equal(wasRecentlyInClient('k', 30_000), true);
    assert.equal(wasRecentlyInClient('k', 61_000), false);
    assert.equal(wasRecentlyInClient('other', 1_000), false);
  });
});
