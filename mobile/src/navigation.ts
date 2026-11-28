import { shellShowsPath, type ShellMode } from '../../apps/web/lib/native-shell';

/**
 * Which addresses the web view opens itself. On an iPhone the app is the
 * assistant only, and on an iPad the whole web app (shellShowsPath). Pages the
 * app does not show, and other sites, open in Safari when the person taps a
 * link to them. A redirect the server makes (home after
 * signing in) stays in the app, and the server sends it to the chat. A frame
 * inside a page is left to the page.
 */
export type Navigation = { url: string; isTopFrame: boolean; navigationType?: string };

export function opensInApp(request: Navigation, appOrigin: string, mode: ShellMode): boolean {
  if (!request.isTopFrame) return true;
  if (request.url === 'about:blank') return true;
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.origin !== appOrigin) return false;
  return shellShowsPath(url.pathname, mode) || request.navigationType !== 'click';
}

/** A link opened in a new window, or from Mail or Messages: only pages the app shows stay in it. */
export function opensInAppFromOutside(url: string, appOrigin: string, mode: ShellMode): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === appOrigin && shellShowsPath(parsed.pathname, mode);
  } catch {
    return false;
  }
}
/** The address to open in the web view for what the sign-in sheet returned. */
export function afterSignIn(returned: string, appOrigin: string): string {
  const params = new URL(returned).searchParams;
  const code = params.get('code');
  if (code) return `${appOrigin}/auth/callback?code=${encodeURIComponent(code)}`;
  const reason = params.get('error_description') || params.get('error') || 'Single sign-on did not finish.';
  return `${appOrigin}/login?error=${encodeURIComponent(reason)}`;
}
