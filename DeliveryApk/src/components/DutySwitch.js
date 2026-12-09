import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, View } from 'react-native';
import { ChevronsLeft, ChevronsRight, Power } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';

const TRACK = 64;
const THUMB = 54;
const PAD = (TRACK - THUMB) / 2;
const COMMIT = 0.7; // share of the track that counts as a decision

/**
 * The Online / Offline switch. The thumb sits at the LEFT when offline and at the RIGHT when online, and the whole track is
 * grey/red when off and green when on, so the state is obvious at a glance. Drag the thumb across to change it; letting go
 * early springs it back. `busy` locks it while the request runs.
 */
export default function DutySwitch({ online, busy, onGoOnline, onGoOffline }) {
  const { colors } = useTheme();
  const x = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0);
  const travel = Math.max(0, width - THUMB - PAD * 2);
  const locked = useRef(false);
  const live = useRef({});
  live.current = { online, busy, travel, onGoOnline, onGoOffline };

  useEffect(() => {
    if (!busy) {
      locked.current = false;
      Animated.spring(x, { toValue: online ? travel : 0, useNativeDriver: true, bounciness: 5 }).start();
    }
  }, [online, busy, travel, x]);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !live.current.busy && !locked.current,
    onMoveShouldSetPanResponder: (_, g) => !live.current.busy && !locked.current && Math.abs(g.dx) > 4,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => {
      const { online: on, travel: t } = live.current;
      x.setValue(Math.max(0, Math.min(t, (on ? t : 0) + g.dx)));
    },
    onPanResponderRelease: (_, g) => {
      const { online: on, travel: t, onGoOnline: yes, onGoOffline: no } = live.current;
      if (locked.current || t <= 0) return;
      const moved = on ? -g.dx : g.dx;
      if (moved >= t * COMMIT) {
        locked.current = true;
        Animated.timing(x, { toValue: on ? 0 : t, duration: 90, useNativeDriver: true }).start();
        (on ? no : yes)?.();
      } else {
        Animated.spring(x, { toValue: on ? t : 0, useNativeDriver: true, bounciness: 6 }).start();
      }
    },
    onPanResponderTerminate: () => {
      const { online: on, travel: t } = live.current;
      if (!locked.current) Animated.spring(x, { toValue: on ? t : 0, useNativeDriver: true }).start();
    },
  }), [x]);

  const t = travel || 1;
  const p = x.interpolate({ inputRange: [0, t], outputRange: [0, 1], extrapolate: 'clamp' });
  const offOpacity = x.interpolate({ inputRange: [0, t], outputRange: [1, 0], extrapolate: 'clamp' });
  const label = online ? 'You are online. Slide to go offline.' : 'You are offline. Slide to go online.';
  // While the request runs the thumb already sits on the other side, so both layers must name the same direction.
  // The direction is the one the request started from: `online` can flip a moment before `busy` ends.
  const from = useRef(online);
  if (!busy) from.current = online;
  const busyText = from.current ? 'Going offline…' : 'Going online…';

  return (
    <View
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      accessible accessibilityRole="switch" accessibilityState={{ checked: !!online, busy: !!busy }} accessibilityLabel={label}
      accessibilityActions={[{ name: 'activate', label: online ? 'Go offline' : 'Go online' }]}
      onAccessibilityAction={() => {
        if (live.current.busy || locked.current) return;
        locked.current = true;
        (online ? onGoOffline : onGoOnline)?.();
      }}
      style={{ height: TRACK, borderRadius: radius.pill, backgroundColor: colors.dangerLight, borderWidth: 1.5, borderColor: online ? colors.success : colors.danger, overflow: 'hidden', justifyContent: 'center' }}
    >
      <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: colors.success, opacity: p }} />

      <Animated.View pointerEvents="none" style={{ position: 'absolute', left: THUMB + PAD + space.md, right: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', opacity: offOpacity }}>
        <AppText variant="bodyStrong" color="danger" numberOfLines={1} style={{ marginRight: space.xs }}>{busy ? busyText : 'OFFLINE · Slide to go online'}</AppText>
        <ChevronsRight size={18} color={colors.danger} />
      </Animated.View>
      <Animated.View pointerEvents="none" style={{ position: 'absolute', left: space.lg, right: THUMB + PAD + space.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', opacity: p }}>
        <ChevronsLeft size={18} color={colors.white} />
        <AppText variant="bodyStrong" numberOfLines={1} style={{ color: colors.white, marginLeft: space.xs }}>{busy ? busyText : 'ONLINE · Slide to go offline'}</AppText>
      </Animated.View>

      <Animated.View
        {...pan.panHandlers}
        style={{ position: 'absolute', left: PAD, width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', elevation: 3, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, transform: [{ translateX: x }] }}
      >
        <Power size={24} color={online ? colors.success : colors.danger} />
      </Animated.View>
    </View>
  );
}
