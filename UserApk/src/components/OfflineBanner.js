import React, { useEffect, useRef, useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { WifiOff, Wifi } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isOffline, getOfflineReason, onNetworkChange, probeNetwork } from '../api/client';

/**
 * A slim bar at the top of every screen while the phone cannot reach the server. It checks again every few seconds, shows
 * "Back online" for a moment when it can, and does not block touches. Mounted once, near the root.
 */
export default function OfflineBanner() {
  const insets = useSafeAreaInsets();
  const [off, setOff] = useState(isOffline());
  const [reason, setReason] = useState(getOfflineReason());
  const [back, setBack] = useState(false);
  const wasOff = useRef(isOffline());

  useEffect(
    () =>
      onNetworkChange(v => {
        setOff(v);
        setReason(getOfflineReason());
        if (!v && wasOff.current) setBack(true);
        wasOff.current = v;
      }),
    [],
  );
  // while offline, ask again every few seconds so the bar goes away by itself
  useEffect(() => {
    if (!off) return undefined;
    const t = setInterval(() => {
      probeNetwork();
    }, 4000);
    return () => clearInterval(t);
  }, [off]);
  useEffect(() => {
    if (!back) return undefined;
    const t = setTimeout(() => setBack(false), 1800);
    return () => clearTimeout(t);
  }, [back]);

  if (!off && !back) return null;
  const good = !off;
  return (
    <View pointerEvents="none" style={[s.wrap, { top: insets.top + 6 }]}>
      <Animated.View
        entering={FadeInUp.duration(200)}
        exiting={FadeOutUp.duration(200)}
        style={[s.pill, { backgroundColor: good ? '#059669' : '#1F2937' }]}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        {good ? <Wifi size={15} color="#fff" /> : <WifiOff size={15} color="#fff" />}
        <Text style={s.text}>{good ? 'Back online' : reason === 'internet' ? 'No internet connection. Trying again…' : 'Server not connected. Trying again…'}</Text>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 9500, elevation: 60 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20 },
  text: { color: '#fff', fontSize: 13, fontWeight: '500' },
});
