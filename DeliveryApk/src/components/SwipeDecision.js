import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, PanResponder, View } from 'react-native';
import { ChevronsLeft, ChevronsRight, GripVertical } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';

const TRACK = 60;
const THUMB = 52;
const PAD = (TRACK - THUMB) / 2;
const COMMIT = 0.72; // share of the way to an end that counts as a decision

/**
 * One full-width toggle. The thumb rests in the middle: slide right to accept, left to reject.
 * Letting go early springs it back. `busy` ('accept' | 'reject' | true) locks it while the request runs.
 */
export default function SwipeDecision({ onAccept, onReject, busy, acceptLabel = 'Accept order', rejectLabel = 'Reject', acceptTint, loadingLabel = 'Accepting…', acceptDisabled = false, rejectDisabled = false, trackBg, trackBorder, thumbBg, thumbBorder, ThumbIcon, thumbIconColor }) {
  const { colors } = useTheme();
  const accent = acceptTint || colors.success;
  const x = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0);
  const max = Math.max(0, (width - THUMB) / 2 - PAD);
  const locked = useRef(false);
  const live = useRef({ max, busy, onAccept, onReject, acceptDisabled, rejectDisabled });
  live.current = { max, busy, onAccept, onReject, acceptDisabled, rejectDisabled };

  useEffect(() => {
    if (!busy) {
      locked.current = false;
      Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 6 }).start();
    }
  }, [busy, x]);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !live.current.busy && !locked.current,
    onMoveShouldSetPanResponder: (_, g) => !live.current.busy && !locked.current && Math.abs(g.dx) > 4,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => {
      const { max: m, acceptDisabled: noYes, rejectDisabled: noNo } = live.current;
      x.setValue(Math.max(noNo ? 0 : -m, Math.min(noYes ? 0 : m, g.dx)));
    },
    onPanResponderRelease: (_, g) => {
      const { max: m, onAccept: yes, onReject: no, acceptDisabled: noYes, rejectDisabled: noNo } = live.current;
      if (locked.current || m <= 0) return;
      if (!noYes && g.dx >= m * COMMIT) {
        locked.current = true;
        Animated.timing(x, { toValue: m, duration: 90, useNativeDriver: true }).start();
        yes?.();
      } else if (!noNo && g.dx <= -m * COMMIT) {
        locked.current = true;
        Animated.timing(x, { toValue: -m, duration: 90, useNativeDriver: true }).start();
        no?.();
      } else {
        Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 6 }).start();
      }
    },
    onPanResponderTerminate: () => {
      if (!locked.current) Animated.spring(x, { toValue: 0, useNativeDriver: true }).start();
    },
  }), [x]);

  const m = max || 1;
  const rejectFade = x.interpolate({ inputRange: [-m, 0], outputRange: [1, 0], extrapolate: 'clamp' });
  const acceptFade = x.interpolate({ inputRange: [0, m], outputRange: [0, 0.18], extrapolate: 'clamp' });
  const accepting = busy === 'accept';

  return (
    <View
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      accessible
      accessibilityLabel={`${acceptLabel} or ${rejectLabel}. Slide right to accept, left to reject.`}
      accessibilityActions={[{ name: 'activate', label: acceptLabel }, { name: 'magicTap', label: rejectLabel }]}
      onAccessibilityAction={e => {
        if (live.current.busy || locked.current) return;
        if (e.nativeEvent.actionName === 'magicTap' ? live.current.rejectDisabled : live.current.acceptDisabled) return;
        locked.current = true;
        (e.nativeEvent.actionName === 'magicTap' ? onReject : onAccept)?.();
      }}
      style={{ height: TRACK, borderRadius: radius.pill, backgroundColor: trackBg || colors.bg, borderWidth: trackBorder ? 1.5 : 1, borderColor: trackBorder || colors.border, overflow: 'hidden', justifyContent: 'center', opacity: busy && !accepting ? 0.6 : 1 }}
    >
      <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: colors.dangerLight, opacity: rejectFade }} />
      <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: accent, opacity: acceptFade }} />

      <View pointerEvents="none" style={{ position: 'absolute', left: space.xl, right: space.xl, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', opacity: rejectDisabled ? 0.45 : 1 }}>
          <ChevronsLeft size={18} color={colors.danger} />
          <AppText variant="bodyStrong" color="danger" style={{ marginLeft: space.xs }}>{rejectLabel}</AppText>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', opacity: acceptDisabled ? 0.45 : 1 }}>
          <AppText variant="bodyStrong" style={{ color: colors.text, marginRight: space.xs }}>{accepting ? loadingLabel : acceptLabel}</AppText>
          <ChevronsRight size={18} color={accent} />
        </View>
      </View>

      <Animated.View
        {...pan.panHandlers}
        style={{ position: 'absolute', left: (width - THUMB) / 2, width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: thumbBg || colors.surface, borderWidth: 1, borderColor: thumbBorder || colors.border, alignItems: 'center', justifyContent: 'center', transform: [{ translateX: x }] }}
      >
        {accepting ? <ActivityIndicator color={accent} /> : (ThumbIcon ? <ThumbIcon size={22} color={thumbIconColor || colors.white} /> : <GripVertical size={22} color={colors.textMuted} />)}
      </Animated.View>
    </View>
  );
}
