import type { ExpoConfig } from 'expo/config';

/**
 * The iOS app is a shell around the hosted web app (docs/MOBILE.md).
 *
 * Set at build time (eas.json profiles, or the EAS environment):
 * - EXPO_PUBLIC_APP_URL: the web app's address, such as https://app.example.com.
 * - IOS_BUNDLE_ID: the bundle identifier registered with Apple.
 * - LOCK_AFTER_MINUTES: how long the app may sit in the background before Face ID is asked again.
 */
const appUrl = process.env.EXPO_PUBLIC_APP_URL || 'http://localhost:3000';
const host = new URL(appUrl).host;
const bundleIdentifier = process.env.IOS_BUNDLE_ID || 'ai.tapestr.mobile';

const config: ExpoConfig = {
  name: 'tapestr.ai',
  slug: 'tapestrai',
  // Must match NATIVE_SCHEME in apps/web/lib/native-shell.ts.
  scheme: 'tapestrai',
  version: '0.1.0',
  orientation: 'default',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  ios: {
    bundleIdentifier,
    supportsTablet: true,
    // Read from https://<host>/.well-known/apple-app-site-association: passkeys and links to the site.
    associatedDomains: appUrl.startsWith('https://') ? [`webcredentials:${host}`, `applinks:${host}`] : [],
    infoPlist: {
      NSMicrophoneUsageDescription: 'tapestr.ai uses the microphone when you speak to the assistant.',
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  plugins: [
    ['expo-local-authentication', { faceIDPermission: 'tapestr.ai uses Face ID to unlock the app.' }],
    'expo-web-browser',
  ],
  extra: {
    appUrl,
    lockAfterMinutes: Number(process.env.LOCK_AFTER_MINUTES || 5),
  },
};

export default config;
