import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { afterSignIn, opensInApp } from './navigation';

const ORIGIN = 'https://app.example.com';

describe('navigation', () => {
  it('keeps the app origin in the app and sends other sites to Safari', () => {
    assert.equal(opensInApp({ url: `${ORIGIN}/funds/1`, isTopFrame: true }, ORIGIN), true);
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
