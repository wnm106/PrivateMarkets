import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicPath } from './public-paths';
import { appleAppSiteAssociation, handSignInToShell, isNativeShell, openChatLink, shellShowsPath, nativeReturnUrl, readNativeShellMessage, signInRedirectTo } from './native-shell';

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
  it('lists the app for passkeys, and opens only chat links in it', () => {
    const doc = appleAppSiteAssociation('ABCDE12345.ai.tapestr.mobile');
    assert.deepEqual(doc?.webcredentials, { apps: ['ABCDE12345.ai.tapestr.mobile'] });
    assert.deepEqual(doc!.applinks.details[0].components, [{ '/': '/chat' }, { '/': '/chat/*' }]);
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

describe('the app shows the assistant only', () => {
  it('shows the chat and what signing in needs', () => {
    for (const path of ['/chat', '/chat/', '/login', '/login/mfa', '/auth/callback', '/auth/native', '/no-access']) {
      assert.equal(shellShowsPath(path), true, path);
    }
    for (const path of ['/', '/funds/abc', '/admin/tenancy', '/s/fund-rec', '/chatter', '/loginx']) {
      assert.equal(shellShowsPath(path), false, path);
    }
  });

  it('opens other pages from a chat answer in Safari when in the app', () => {
    const opened: string[] = [];
    const pushed: string[] = [];
    const win = (ua: string) => ({
      navigator: { userAgent: ua },
      location: { origin: 'https://app.example' },
      open: (url: string) => { opened.push(url); return null; },
    }) as unknown as Window;
    openChatLink('/funds/abc', (to) => pushed.push(to), win(SHELL));
    openChatLink('/chat', (to) => pushed.push(to), win(SHELL));
    openChatLink('/funds/abc', (to) => pushed.push(to), win(SAFARI));
    assert.deepEqual(opened, ['https://app.example/funds/abc']);
    assert.deepEqual(pushed, ['/chat', '/funds/abc']);
  });
});
