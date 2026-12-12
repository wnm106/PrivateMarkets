import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isPublicPath, showsWelcome } from './public-paths';

describe('isPublicPath', () => {
  it('opens the sign-in pages and portal forms, and nothing under them', () => {
    for (const path of ['/welcome', '/welcome/', '/login', '/no-access', '/auth/callback', '/portal/0123abc']) assert.equal(isPublicPath(path), true, path);
    for (const path of ['/', '/welcome/form-preview', '/login/x', '/portal', '/portalx', '/workflows', '/funds/123']) assert.equal(isPublicPath(path), false, path);
  });

  it('opens the Excel sign-in page and the add-in files, and nothing else under /excel', () => {
    for (const path of ['/excel/connect', '/excel/addin/taskpane.html', '/excel/addin/functions.json']) assert.equal(isPublicPath(path), true, path);
    for (const path of ['/excel', '/excel/other', '/excel/connect/x', '/excel/addin']) assert.equal(isPublicPath(path), false, path);
  });
});

describe('showsWelcome', () => {
  const none = new URLSearchParams();

  it('is the front door only', () => {
    assert.equal(showsWelcome('/', none, false), true);
    assert.equal(showsWelcome('/', new URLSearchParams('utm_source=mail'), false), true);
    for (const path of ['/welcome', '/login', '/funds/123']) assert.equal(showsWelcome(path, none, false), false, path);
  });

  it('leaves the mobile app and a sign-in that came back to the root on sign-in', () => {
    assert.equal(showsWelcome('/', none, true), false);
    assert.equal(showsWelcome('/', new URLSearchParams('error=access_denied'), false), false);
    assert.equal(showsWelcome('/', new URLSearchParams('code=abc'), false), false);
  });
});
