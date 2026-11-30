import { NextRequest, NextResponse } from 'next/server';
import { nativeReturnUrl } from '@/lib/native-shell';

/**
 * Where an identity provider returns a sign-in that the iOS app started (lib/native-shell.ts).
 * This runs in the system sign-in sheet, which does not have the web view's cookies,
 * so the code is not exchanged here. It is passed back to the app, and the app opens
 * /auth/callback with it in the web view, which holds the PKCE verifier.
 */
export function GET(request: NextRequest) {
  return NextResponse.redirect(nativeReturnUrl(new URL(request.url).searchParams));
}
