import React from 'react';
import { StyleSheet, TouchableOpacity } from 'react-native';
import { WifiOff } from 'lucide-react-native';
import AppText from './AppText';
import { useNetworkState } from '../utils/network';
import { probeNow } from '../api/client';
import { fs, fw } from '../theme/typography';

/** A thin strip under the top bar while the server cannot be reached. Tap it to try again at once. It leaves by itself when the connection is back. */
export default function OfflineBanner() {
  const { online, reason } = useNetworkState();
  if (online) return null;
  const noInternet = reason === 'internet';
  return (
    <TouchableOpacity
      style={s.bar}
      onPress={probeNow}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLiveRegion="polite"
      accessibilityLabel={noInternet ? 'No internet connection. Showing what was loaded last. Tap to try again.' : 'Server not connected. Showing what was loaded last. Tap to try again.'}
    >
      <WifiOff color="#FFFFFF" size={14} />
      <AppText style={s.text} numberOfLines={1}>{noInternet ? 'No internet.' : 'Server not connected.'} Showing what was loaded last. Tap to retry.</AppText>
    </TouchableOpacity>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 30, paddingHorizontal: 12, backgroundColor: '#DC2626' },
  text: { color: '#FFFFFF', fontSize: fs.meta, fontWeight: fw.semibold },
});
