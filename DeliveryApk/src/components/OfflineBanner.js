import React from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WifiOff } from 'lucide-react-native';
import { space, useTheme } from '../theme';
import { useNetworkState } from '../utils/network';
import AppText from './AppText';

/**
 * A strip shown at the very top while the server cannot be reached. It sits over the screen (not above it, the screens already
 * keep clear of the status bar) and clears the status bar itself. The screens refresh themselves when the connection returns.
 */
export default function OfflineBanner() {
  const { online, reason } = useNetworkState();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  if (online) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1000, elevation: 1000, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.danger, paddingTop: insets.top + space.xs, paddingBottom: space.sm }}
    >
      <WifiOff size={14} color={colors.white} />
      <AppText variant="smallStrong" color={colors.white} style={{ marginLeft: space.sm }}>{reason === 'internet' ? 'No internet connection. Reconnecting…' : 'Server not connected. Reconnecting…'}</AppText>
    </View>
  );
}
