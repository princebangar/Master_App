import React, { useEffect, useRef, useState } from 'react';
import { StatusBar, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CloudOff } from 'lucide-react-native';
import AppText from './AppText';
import { Alert } from './AppAlert';
import { useTheme } from '../theme';
import { fs, fw } from '../theme/typography';
import { Button, GhostButton } from '../screens/auth/ui';

/**
 * A module this platform switched off (Master > Feature flags): every kind of partner is off, or the signed-in partner's own kind is.
 * The session is kept, so when the module is switched on again the app opens where it was. "Check again" asks the server once
 * (a double tap is one check); the app also asks when it comes back to the front. A signed-in partner may sign out instead.
 */
export default function ServiceUnavailable({ onRetry, onSignOut }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const check = async () => {
    if (busy) return;
    setBusy(true);
    try { await onRetry(); } finally { if (alive.current) setBusy(false); }
  };
  const signOut = () => Alert.alert('Sign out?', 'You will need your phone number and a code to sign in again.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out', style: 'destructive', onPress: onSignOut },
  ]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom + 16, paddingHorizontal: 24, justifyContent: 'center' }}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />
      <View style={{ alignItems: 'center' }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}>
          <CloudOff color={colors.primary} size={32} />
        </View>
        <AppText accessibilityRole="header" style={{ color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 20, textAlign: 'center' }}>
          Service not available
        </AppText>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 8, textAlign: 'center' }}>
          This service is not available right now. Please check back later.
        </AppText>
      </View>
      <View style={{ marginTop: 28 }}>
        <Button title="Check again" loadingTitle="Checking..." onPress={check} loading={busy} disabled={busy} />
        {onSignOut ? <GhostButton title="Sign out" onPress={signOut} disabled={busy} /> : null}
      </View>
    </View>
  );
}
