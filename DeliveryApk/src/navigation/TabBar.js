import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, Vibration, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Home, Wallet, History, User } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import AppText from '../components/AppText';
import Pressable from '../components/Pressable';
import { useDuty } from '../context/DutyContext';

const ICONS = { Home, Wallet, History, Profile: User };

// The brand colour is dark on the dark bar, so the active tab uses a lighter tint of it (still the brand's hue).
const lighten = (hex, k = 0.55) => {
  if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return `#${c.map(v => Math.round(v + (255 - v) * k).toString(16).padStart(2, '0')).join('')}`;
};
const BAR_PAD = 6;
const TAB_W = 72; // width of one tab: the bar is as wide as its four tabs, centred, not edge to edge
const EASE = Easing.out(Easing.cubic);

function triggerHaptic() {
  try {
    Vibration.vibrate(Platform.OS === 'android' ? 10 : undefined);
  } catch (_) {}
}

function TabItem({ name, focused, dot, onPress }) {
  const { colors, headerGradient } = useTheme();
  const scale = useSharedValue(focused ? 1.12 : 1);
  useEffect(() => {
    scale.value = withTiming(focused ? 1.12 : 1, { duration: 160, easing: EASE });
  }, [focused, scale]);
  const iconStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  const color = focused ? lighten(colors.primary) : 'rgba(255,255,255,0.7)';
  const Icon = ICONS[name];
  return (
    <Pressable
      accessibilityLabel={name}
      accessibilityState={{ selected: focused }}
      style={s.tab}
      onPress={() => {
        if (!focused) triggerHaptic();
        onPress();
      }}
    >
      <Animated.View style={iconStyle}>
        <Icon size={22} color={color} strokeWidth={focused ? 2.5 : 2} />
        {dot ? <View style={[s.dot, { backgroundColor: colors.danger, borderColor: headerGradient[0] }]} /> : null}
      </Animated.View>
      <AppText style={[s.label, { color }, focused && s.labelOn]} numberOfLines={1}>{name}</AppText>
    </Pressable>
  );
}

/**
 * The bottom bar: four tabs, drawn like the partner app's: a floating dark bar (the top bar's colour) with a highlight pill that slides to the
 * active tab. A dot on Home while a delivery is in progress.
 */
export default function TabBar({ state, navigation }) {
  const { colors, headerGradient } = useTheme();
  const insets = useSafeAreaInsets();
  const { active } = useDuty();
  const [barW, setBarW] = useState(0);
  const count = state.routes.length;
  const tabW = barW ? (barW - BAR_PAD * 2) / count : 0;
  const x = useSharedValue(0);

  useEffect(() => {
    x.value = withTiming(BAR_PAD + state.index * tabW, { duration: 200, easing: EASE });
  }, [state.index, tabW, x]);
  const pillStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  return (
    <View style={[s.wrap, { backgroundColor: colors.bg, paddingBottom: Math.max(insets.bottom, 10) }]}>
      <View
        onLayout={e => setBarW(e.nativeEvent.layout.width)}
        style={[s.bar, { width: count * TAB_W + BAR_PAD * 2, maxWidth: '100%', backgroundColor: headerGradient[0], borderColor: 'rgba(255,255,255,0.12)', shadowColor: '#000000', shadowOpacity: 0.35 }]}
      >
        {tabW > 0 && <Animated.View pointerEvents="none" style={[s.pill, { width: tabW, backgroundColor: 'rgba(255,255,255,0.1)' }, pillStyle]} />}
        {state.routes.map((route, i) => (
          <TabItem
            key={route.key}
            name={route.name}
            focused={state.index === i}
            dot={route.name === 'Home' && !!active}
            onPress={() => {
              const e = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
              if (state.index !== i && !e.defaultPrevented) navigation.navigate(route.name);
            }}
          />
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingTop: 8, alignItems: 'center' },
  bar: {
    height: 68,
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: BAR_PAD,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  pill: { position: 'absolute', top: 7, bottom: 7, left: 0, borderRadius: 20 },
  tab: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'center', gap: 3 },
  label: { fontSize: 10, fontWeight: '600' },
  labelOn: { fontWeight: '700' },
  dot: { position: 'absolute', top: -3, right: -6, width: 9, height: 9, borderRadius: radius.pill, borderWidth: 1.5 },
});
