import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Vibration, Platform } from 'react-native';
import AppText from './AppText';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { House, ShoppingBag, Boxes, Store, Compass } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useHeaderGradient } from '../utils/headerGradient';
import Press from './Pressable';

const BAR_PAD = 6;
const EASE = Easing.out(Easing.cubic);

import { useVocab } from '../utils/vertical';
import { fs, fw } from '../theme/typography';

const TABS = [
  { key: 'dashboard', label: 'Home', Icon: House },
  { key: 'inventory', label: 'Inventory', Icon: Boxes },
  { key: 'orders', label: 'Orders', Icon: ShoppingBag },
  { key: 'outlet', label: 'Outlets', Icon: Store },
  { key: 'hub', label: 'Explore', Icon: Compass },
];

function triggerHaptic() {
  try {
    Vibration.vibrate(Platform.OS === 'android' ? 10 : undefined);
  } catch (_) {}
}

function TabItem({ tab, focused, badge, onPress }) {
  const { colors } = useTheme();
  const scale = useSharedValue(focused ? 1.1 : 1);

  useEffect(() => {
    scale.value = withTiming(focused ? 1.12 : 1, { duration: 160, easing: EASE });
  }, [focused, scale]);

  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const c = focused ? colors.primary : 'rgba(255,255,255,0.7)';
  const { Icon } = tab;

  return (
    <Press
      style={s.tab}
      onPress={() => {
        // A tab that is "focused" can still be showing one of its sub-screens (Explore > Offers): tapping it goes back to the tab itself.
        if (!focused) triggerHaptic();
        onPress();
      }}
    >
      <Animated.View style={iconStyle}>
        <Icon size={22} color={c} strokeWidth={focused ? 2.5 : 2} />
        {badge > 0 && (
          <View
            style={[
              s.badge,
              { backgroundColor: colors.primary, borderColor: 'transparent' },
            ]}
          >
            <AppText style={s.badgeText}>{badge > 9 ? '9+' : badge}</AppText>
          </View>
        )}
      </Animated.View>
      <AppText
        style={[s.label, { color: c }, focused && s.labelOn]}
        numberOfLines={1}
      >
        {tab.label}
      </AppText>
    </Press>
  );
}

/** Floating bottom bar with a highlight pill that slides to the active tab. */
export default function TabBar({ active, onSelect, ordersBadge = 0, tabs, badges }) {
  const { colors } = useTheme();
  const gradient = useHeaderGradient();
  const insets = useSafeAreaInsets();
  const vocab = useVocab();
  const [barW, setBarW] = useState(0);
  // `tabs` lets another kind of partner (the service-provider worker) use the same bar with its own tabs
  const list = tabs || TABS;
  const index = Math.max(
    0,
    list.findIndex(t => t.key === active),
  );
  const tabW = barW ? (barW - BAR_PAD * 2) / list.length : 0;
  const x = useSharedValue(0);

  useEffect(() => {
    x.value = withTiming(BAR_PAD + index * tabW, { duration: 200, easing: EASE });
  }, [index, tabW, x]);

  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
  }));

  return (
    <View
      style={[
        s.wrap,
        { backgroundColor: colors.bg, paddingBottom: Math.max(insets.bottom, 10) },
      ]}
    >
      <View
        onLayout={e => setBarW(e.nativeEvent.layout.width)}
        style={[
          s.bar,
          {
            backgroundColor: gradient[0],
            borderColor: 'rgba(255,255,255,0.12)',
            shadowColor: '#000000',
            shadowOpacity: 0.35,
          },
        ]}
      >
        {tabW > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[
              s.pill,
              { width: tabW, backgroundColor: 'rgba(255,255,255,0.1)' },
              pillStyle,
            ]}
          />
        )}
        {list.map(tab => (
          <TabItem
            key={tab.key}
            tab={!tabs && vocab.isQc ?{ ...tab, label: { inventory: 'Products', outlet: 'Store' }[tab.key] || tab.label } : tab}
            focused={active === tab.key}
            badge={badges ? badges[tab.key] || 0 : tab.key === 'orders' ? ordersBadge : 0}
            onPress={() => onSelect(tab.key)}
          />
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingTop: 8 },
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
  pill: {
    position: 'absolute',
    top: 7,
    bottom: 7,
    left: 0,
    borderRadius: 20,
  },
  tab: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'center', gap: 3 },
  label: { fontSize: fs.meta, fontWeight: fw.semibold },
  labelOn: { fontWeight: fw.bold },
  badge: {
    position: 'absolute',
    top: -6,
    right: -10,
    minWidth: 17,
    height: 17,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: { color: '#FFFFFF', fontSize: fs.meta, fontWeight: fw.semibold },
});
