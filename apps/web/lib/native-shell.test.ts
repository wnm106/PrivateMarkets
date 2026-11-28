import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicPath } from './public-paths';
import { appleAppSiteAssociation, handSignInToShell, isNativeShell, nativeReturnUrl, readNativeShellMessage, signInRedirectTo } from './native-shell';

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const SHELL = `${SAFARI} TapestrAIMobile/1`;

describe('native shell', () => {
  it('knows the app from its user agent', () => {
    assert.equal(isNativeShell(SHELL), true);
    assert.equal(isNativeShell(SAFARI), false);
    assert.equal(isNativeShell(null), false);
  });

  it('sends a sign-in started in the app back to the app', () => {
    assert.equal(signInRedirectTo('https://app.example', SHELL), 'https://app.example/auth/native');
    assert.equal(signInRedirectTo('https://app.example', SAFARI), 'https://app.example/auth/callback');
  });

  it('passes only the code and error fields to the app', () => {
    assert.equal(nativeReturnUrl(new URLSearchParams('code=abc&next=https://evil.example')), 'tapestrai://auth/callback?code=abc');
    assert.equal(
      nativeReturnUrl(new URLSearchParams('error=access_denied&error_description=No')),
      'tapestrai://auth/callback?error=access_denied&error_description=No',
    );
    assert.equal(nativeReturnUrl(new URLSearchParams('')), 'tapestrai://auth/callback?error=missing_code');
  });

  it('reads only https sign-in messages', () => {
    assert.deepEqual(readNativeShellMessage('{"type":"sign-in","url":"https://idp.example/x"}'), { type: 'sign-in', url: 'https://idp.example/x' });
    assert.equal(readNativeShellMessage('{"type":"sign-in","url":"javascript:alert(1)"}'), null);
    assert.equal(readNativeShellMessage('{"type":"other"}'), null);
    assert.equal(readNativeShellMessage('not json'), null);
  });

  it('hands the address to the app only when the app is there', () => {
    const sent: string[] = [];
    assert.equal(handSignInToShell('https://idp.example', { ReactNativeWebView: { postMessage: (m: string) => sent.push(m) } }), true);
    assert.deepEqual(JSON.parse(sent[0]), { type: 'sign-in', url: 'https://idp.example' });
    assert.equal(handSignInToShell('https://idp.example', {}), false);
  });
});

describe('apple-app-site-association', () => {
  it('lists the app for links and passkeys, keeping sign-in in the browser', () => {
    const doc = appleAppSiteAssociation('ABCDE12345.ai.tapestr.mobile');
    assert.deepEqual(doc?.webcredentials, { apps: ['ABCDE12345.ai.tapestr.mobile'] });
    const components = doc!.applinks.details[0].components;
    assert.deepEqual(components[0], { '/': '/auth/*', exclude: true });
    assert.deepEqual(components.at(-1), { '/': '/*' });
  });

  it('is absent until a well-formed app id is set', () => {
    assert.equal(appleAppSiteAssociation(undefined), null);
    assert.equal(appleAppSiteAssociation(''), null);
    assert.equal(appleAppSiteAssociation('ai.tapestr.mobile'), null);
  });

  it('serves /auth/native to a signed-out visitor', () => {
    assert.equal(isPublicPath('/auth/native'), true);
    assert.equal(isPublicPath('/.well-known/apple-app-site-association'), true);
  });
});
