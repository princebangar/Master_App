import React, { useCallback, useRef, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CloudOff } from 'lucide-react-native';
import { useThemedStyles } from '../theme';
import { EmptyState } from './Kit';
import { useAllModulesOff, useAppConfig } from '../navigation/AppConfigContext';

/**
 * Every module is switched off (Master > Feature flags): the app has nothing to offer, so it says so instead of showing
 * an empty home. "Check again" asks the server once more (a tap while it is already asking is ignored); the app also asks
 * on its own when it comes back to the front.
 */
export function ServiceUnavailableScreen() {
  const s = useThemedStyles(makeStyles);
  const { refresh } = useAppConfig();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const check = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await refresh();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [refresh]);
  return (
    <SafeAreaView style={s.screen}>
      <View style={s.center}>
        <EmptyState
          icon={CloudOff}
          title="Service not available"
          body="This service is not available right now. Please check back later."
          actionLabel={busy ? 'Checking...' : 'Check again'}
          onAction={check}
        />
      </View>
    </SafeAreaView>
  );
}

/** Renders the app, or the screen above when every module is off. */
export default function ModulesGate({ children }) {
  const allOff = useAllModulesOff();
  return allOff ? <ServiceUnavailableScreen /> : children;
}

const makeStyles = colors =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    center: { flex: 1, justifyContent: 'center' },
  });
