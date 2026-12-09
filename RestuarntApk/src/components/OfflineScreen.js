import React, { useEffect, useRef, useState } from 'react';
import { StatusBar, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WifiOff } from 'lucide-react-native';
import AppText from './AppText';
import { Alert } from './AppAlert';
import { useTheme } from '../theme';
import { fs, fw } from '../theme/typography';
import { useNetworkState } from '../utils/network';
import { Button, GhostButton } from '../screens/auth/ui';

/**
 * Shown at start when the partner is signed in on this phone but the server cannot be reached to check the session
 * (before, the app fell back to the sign-up screen, which read as "you were signed out"). The session is kept.
 * "Try again" checks once (a double tap is one check); when the connection comes back by itself it checks on its own.
 */
export default function OfflineScreen({ onRetry, onSignOut }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { online, reason } = useNetworkState();
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const tryAgain = async () => {
    if (busy) return;
    setBusy(true);
    try { await onRetry(); } finally { if (alive.current) setBusy(false); }
  };
  // the client probes the server in the background: once it answers, check the session without waiting for a tap
  useEffect(() => { if (online) tryAgain(); }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  const noInternet = reason === 'internet';
  const signOut = () => Alert.alert('Sign out?', 'You will need your phone number and a code to sign in again.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out', style: 'destructive', onPress: onSignOut },
  ]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom + 16, paddingHorizontal: 24, justifyContent: 'center' }}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />
      <View style={{ alignItems: 'center' }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.dangerLight, alignItems: 'center', justifyContent: 'center' }}>
          <WifiOff color={colors.danger} size={32} />
        </View>
        <AppText accessibilityRole="header" style={{ color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 20, textAlign: 'center' }}>
          {noInternet ? 'No internet connection' : 'Cannot reach the server'}
        </AppText>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 8, textAlign: 'center' }}>
          {noInternet
            ? 'Turn on mobile data or Wi-Fi. You are still signed in; the app opens as soon as it is back.'
            : 'The server is not answering right now. You are still signed in; the app opens as soon as it answers.'}
        </AppText>
      </View>
      <View style={{ marginTop: 28 }}>
        <Button title="Try again" loadingTitle="Checking..." onPress={tryAgain} loading={busy} disabled={busy} />
        <GhostButton title="Sign out" onPress={signOut} disabled={busy} />
      </View>
    </View>
  );
}
