import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Image, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import * as LocalAuthentication from 'expo-local-authentication';
import * as WebBrowser from 'expo-web-browser';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { NATIVE_HOME, NATIVE_RETURN_URL, nativeUserAgentSuffix, readNativeShellMessage, type ShellMode } from '../apps/web/lib/native-shell';
import { nextLockState, OPENING, unlocked, unlockProblem, type AppPhase, type LockState } from './src/lock';
import { afterSignIn, opensInApp, opensInAppFromOutside } from './src/navigation';

const extra = (Constants.expoConfig?.extra || {}) as { appUrl?: string; lockAfterMinutes?: number };
const APP_URL = extra.appUrl || 'http://localhost:3000';
const APP_ORIGIN = new URL(APP_URL).origin;
// On an iPhone the app is the assistant only; on an iPad, the whole web app (apps/web/lib/native-shell.ts).
const MODE: ShellMode = Platform.OS === 'ios' && Platform.isPad ? 'full' : 'chat';
const HOME_URL = MODE === 'full' ? APP_URL : `${APP_ORIGIN}${NATIVE_HOME}`;
const LOCK_AFTER_MS = Math.max(0, extra.lockAfterMinutes ?? 5) * 60_000;
const USER_AGENT_SUFFIX = nativeUserAgentSuffix(Constants.expoConfig?.version || '0', MODE);

export default function App() {
  // WebView's default type argument (undefined) collapses its props to never, so it is given one.
  const web = useRef<WebView<object>>(null);
  const [lock, setLock] = useState<LockState>(OPENING);
  const [problem, setProblem] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [source, setSource] = useState({ uri: HOME_URL });

  const open = useCallback((url: string) => {
    // A new object, so the web view goes there even when it is the same address.
    setSource({ uri: url });
  }, []);

  const lockRef = useRef<LockState>(OPENING);
  const unlockingRef = useRef(false);
  const askedRef = useRef(false);
  const setLockState = useCallback((next: LockState) => {
    lockRef.current = next;
    setLock(next);
  }, []);

  const unlock = useCallback(async () => {
    if (unlockingRef.current) return;
    unlockingRef.current = true;
    askedRef.current = true;
    setUnlocking(true);
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock tapestr.ai',
        fallbackLabel: 'Use passcode',
        disableDeviceFallback: false,
      });
      if (result.success) {
        setProblem(null);
        setLockState(unlocked(lockRef.current));
      } else {
        setProblem(unlockProblem(result.error));
      }
    } finally {
      unlockingRef.current = false;
      setUnlocking(false);
    }
  }, [setLockState]);

  // Face ID is asked for when the app opens, and when it comes back from the
  // background locked. After a failed or cancelled prompt the person taps Unlock.
  useEffect(() => {
    if (AppState.currentState === 'active') void unlock();
    const subscription = AppState.addEventListener('change', (phase) => {
      if (phase !== 'active' && phase !== 'inactive' && phase !== 'background') return;
      const before = lockRef.current;
      const next = nextLockState(before, phase as AppPhase, Date.now(), LOCK_AFTER_MS);
      setLockState(next);
      if (phase === 'active' && next.locked && (before.backgroundedAt !== null || !askedRef.current)) void unlock();
    });
    return () => subscription.remove();
  }, [unlock, setLockState]);

  // A link to the site opened from Mail, Messages or Safari opens here.
  useEffect(() => {
    const go = (url: string | null | undefined) => {
      if (url && opensInAppFromOutside(url, APP_ORIGIN, MODE)) open(url);
    };
    void Linking.getInitialURL().then(go);
    const subscription = Linking.addEventListener('url', ({ url }) => go(url));
    return () => subscription.remove();
  }, [open]);

  const onMessage = useCallback(async (event: WebViewMessageEvent) => {
    const message = readNativeShellMessage(event.nativeEvent.data);
    if (!message) return;
    // Single sign-on runs in the system sign-in sheet (apps/web/lib/native-shell.ts).
    const result = await WebBrowser.openAuthSessionAsync(message.url, NATIVE_RETURN_URL);
    if (result.type === 'success') open(afterSignIn(result.url, APP_ORIGIN));
  }, [open]);

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      {/* The page pads itself for the notch and home bar (viewport-fit=cover). */}
      <View style={styles.fill}>
        <WebView<object>
          ref={web}
          source={source}
          style={styles.fill}
          applicationNameForUserAgent={USER_AGENT_SUFFIX}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={(request) => {
            if (opensInApp(request, APP_ORIGIN, MODE)) return true;
            if (/^https?:/.test(request.url)) void Linking.openURL(request.url);
            return false;
          }}
          onOpenWindow={({ nativeEvent }) => {
            if (opensInAppFromOutside(nativeEvent.targetUrl, APP_ORIGIN, MODE)) open(nativeEvent.targetUrl);
            else void Linking.openURL(nativeEvent.targetUrl);
          }}
          // A link's preview would take the long-press, which opens a value's sources.
          allowsLinkPreview={false}
          allowsBackForwardNavigationGestures
          pullToRefreshEnabled
          contentInsetAdjustmentBehavior="never"
          mediaCapturePermissionGrantType="prompt"
          onContentProcessDidTerminate={() => web.current?.reload()}
          webviewDebuggingEnabled={__DEV__}
        />
        {lock.covered && (
          <SafeAreaView style={styles.cover} accessibilityViewIsModal>
            <Image source={require('./assets/icon.png')} style={styles.logo} accessibilityIgnoresInvertColors />
            {lock.locked && (
              <>
                <Text style={styles.title}>tapestr.ai is locked</Text>
                {problem && <Text style={styles.problem}>{problem}</Text>}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void unlock()}
                  disabled={unlocking}
                  style={({ pressed }) => [styles.button, (pressed || unlocking) && styles.buttonPressed]}
                >
                  <Text style={styles.buttonText}>{unlocking ? 'Unlocking…' : 'Unlock with Face ID'}</Text>
                </Pressable>
              </>
            )}
          </SafeAreaView>
        )}
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#ffffff' },
  cover: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  logo: { width: 72, height: 72, borderRadius: 16, marginBottom: 24 },
  title: { fontSize: 20, fontWeight: '600', color: '#0f172a', marginBottom: 12 },
  problem: { fontSize: 15, color: '#475569', textAlign: 'center', marginBottom: 20 },
  button: { minHeight: 44, paddingHorizontal: 24, borderRadius: 10, backgroundColor: '#0f172a', alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { opacity: 0.7 },
  buttonText: { fontSize: 17, fontWeight: '600', color: '#ffffff' },
});
