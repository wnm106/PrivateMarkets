/**
 * Which addresses the web view opens itself. Everything on the app's own
 * origin stays in the app; another site opens in Safari, and a frame inside
 * a page (a dashboard, a document preview) is left to the page.
 */
export type Navigation = { url: string; isTopFrame: boolean };

export function opensInApp(request: Navigation, appOrigin: string): boolean {
  if (!request.isTopFrame) return true;
  if (request.url === 'about:blank') return true;
  try {
    return new URL(request.url).origin === appOrigin;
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
