/**
 * The iOS app (mobile/) is a shell around this web app. These are the few
 * places the two have to agree. See docs/MOBILE.md.
 *
 * - The shell adds NATIVE_SHELL_TOKEN to the web view's user agent, so a page
 *   can tell it is inside the app.
 * - Single sign-on cannot run inside the web view: some identity providers
 *   refuse embedded browsers. The page hands the sign-in address to the shell
 *   (a NativeShellMessage), the shell opens it in the system sign-in sheet, and
 *   the identity provider returns to NATIVE_CALLBACK_PATH. That page passes the
 *   code back to the app on NATIVE_SCHEME. The shell then opens /auth/callback
 *   with the code in the web view, which holds the PKCE verifier cookie, so
 *   the code is only usable there.
 */

export const NATIVE_SHELL_TOKEN = 'TapestrAIMobile';
export const NATIVE_SCHEME = 'tapestrai';
export const NATIVE_CALLBACK_PATH = '/auth/native';
/** Where the shell is sent back to, with the code or the error. */
export const NATIVE_RETURN_URL = `${NATIVE_SCHEME}://auth/callback`;

export type NativeShellMessage = { type: 'sign-in'; url: string };

export function isNativeShell(userAgent: string | null | undefined): boolean {
  return Boolean(userAgent && userAgent.includes(`${NATIVE_SHELL_TOKEN}/`));
}

/** The address the identity provider returns to: the app's own callback, or the shell's. */
export function signInRedirectTo(origin: string, userAgent: string | null | undefined): string {
  return `${origin}${isNativeShell(userAgent) ? NATIVE_CALLBACK_PATH : '/auth/callback'}`;
}

/**
 * The shell's return address for what the identity provider sent back. Only
 * the code and the error fields are carried, so this page cannot be used to
 * send anything else to the app.
 */
export function nativeReturnUrl(params: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const key of ['code', 'error', 'error_code', 'error_description']) {
    const value = params.get(key);
    if (value) out.set(key, value);
  }
  if (!out.has('code') && !out.has('error')) out.set('error', 'missing_code');
  return `${NATIVE_RETURN_URL}?${out.toString()}`;
}

/** Reads a message from the page. Anything else is null and is ignored. */
export function readNativeShellMessage(raw: string): NativeShellMessage | null {
  try {
    const value = JSON.parse(raw) as Partial<NativeShellMessage>;
    if (value?.type === 'sign-in' && typeof value.url === 'string' && /^https:\/\//.test(value.url)) {
      return { type: 'sign-in', url: value.url };
    }
  } catch {
    // Not a message from the page.
  }
  return null;
}

type ShellWindow = { ReactNativeWebView?: { postMessage: (message: string) => void } };

/**
 * Hands a sign-in address to the shell. Returns false outside the app, and the
 * page then navigates to the address itself.
 */
export function handSignInToShell(url: string, win: unknown = typeof window === 'undefined' ? undefined : window): boolean {
  const bridge = (win as ShellWindow | undefined)?.ReactNativeWebView;
  if (!bridge) return false;
  const message: NativeShellMessage = { type: 'sign-in', url };
  bridge.postMessage(JSON.stringify(message));
  return true;
}

/**
 * The apple-app-site-association document for "<Team ID>.<bundle id>" values,
 * comma-separated. Null when none are set or one is not in that form.
 */
export function appleAppSiteAssociation(appIds: string | null | undefined) {
  const ids = (appIds || '').split(',').map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0 || ids.some((id) => !/^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/.test(id))) return null;
  return {
    applinks: {
      details: [{
        appIDs: ids,
        // Only the chat opens in the app. A link to anything else opens in Safari,
        // where the whole web app is.
        components: [{ '/': NATIVE_HOME }, { '/': `${NATIVE_HOME}/*` }],
      }],
    },
    webcredentials: { apps: ids },
  };
}

/**
 * The iOS app is the assistant only. NATIVE_HOME is where it opens, and the
 * pages below are the only ones it shows: the chat, and what signing in needs.
 * A signed-in request from the app for any other page is sent to NATIVE_HOME
 * (middleware.ts). A link the person taps to one opens in Safari instead.
 */
export const NATIVE_HOME = '/chat';
const SHELL_PAGES = [NATIVE_HOME, '/login', '/no-access'];
const SHELL_PREFIXES = [`${NATIVE_HOME}/`, '/login/', '/auth/'];

export function shellShowsPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return SHELL_PAGES.includes(path) || SHELL_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Opens a link from the chat. In the app, the rest of the web app opens in
 * Safari (the shell sends a new window there). Elsewhere it opens in place.
 */
export function openChatLink(href: string, push: (href: string) => void, win: Window | undefined = typeof window === 'undefined' ? undefined : window): void {
  if (win && isNativeShell(win.navigator.userAgent) && !shellShowsPath(new URL(href, win.location.origin).pathname)) {
    win.open(new URL(href, win.location.origin).toString(), '_blank');
    return;
  }
  push(href);
}
