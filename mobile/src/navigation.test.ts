import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { afterSignIn, opensInApp, opensInAppFromOutside } from './navigation';

const ORIGIN = 'https://app.example.com';

describe('navigation', () => {
  it('keeps the chat in the app and sends a tapped link to the rest of the web app to Safari', () => {
    assert.equal(opensInApp({ url: `${ORIGIN}/chat`, isTopFrame: true, navigationType: 'click' }, ORIGIN), true);
    assert.equal(opensInApp({ url: `${ORIGIN}/login/mfa`, isTopFrame: true, navigationType: 'other' }, ORIGIN), true);
    assert.equal(opensInApp({ url: `${ORIGIN}/funds/1`, isTopFrame: true, navigationType: 'click' }, ORIGIN), false);
  });

  it('lets a server redirect through, for the server to send to the chat', () => {
    assert.equal(opensInApp({ url: `${ORIGIN}/`, isTopFrame: true, navigationType: 'other' }, ORIGIN), true);
  });

  it('opens only the chat and sign-in from a new window or another app', () => {
    assert.equal(opensInAppFromOutside(`${ORIGIN}/chat`, ORIGIN), true);
    assert.equal(opensInAppFromOutside(`${ORIGIN}/funds/1`, ORIGIN), false);
    assert.equal(opensInAppFromOutside('https://other.example/chat', ORIGIN), false);
  });

  it('sends other sites to Safari', () => {
    assert.equal(opensInApp({ url: 'https://app.example.com.evil.test/', isTopFrame: true }, ORIGIN), false);
    assert.equal(opensInApp({ url: 'https://docs.example.org/x.pdf', isTopFrame: true }, ORIGIN), false);
    assert.equal(opensInApp({ url: 'tapestrai://auth/callback?code=x', isTopFrame: true }, ORIGIN), false);
  });

  it('leaves frames inside a page to the page', () => {
    assert.equal(opensInApp({ url: 'https://charts.example.org/embed', isTopFrame: false }, ORIGIN), true);
  });

  it('finishes a sign-in in the web view, which holds the PKCE verifier', () => {
    assert.equal(afterSignIn('tapestrai://auth/callback?code=a%2Bb', ORIGIN), `${ORIGIN}/auth/callback?code=a%2Bb`);
    assert.equal(afterSignIn('tapestrai://auth/callback?error=access_denied', ORIGIN), `${ORIGIN}/login?error=access_denied`);
  });
});
