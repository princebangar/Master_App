import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useThemedStyles, useVertical } from '../theme';

/**
 * The little mark in front of a section heading ("Popular dishes", "Shop by brand", "Restaurants near you"): a rounded square in the
 * service's tint with a lucide icon in its colour. `tone="badge99"` is the 99 Store's own green "99" mark. Decorative (hidden from
 * screen readers: the heading beside it says the same).
 */
export default function SectionIcon({ icon: Icon, tone = 'food', service = 'food' }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical(service);
  if (tone === 'badge99') {
    return (
      <View style={[s.box, s.badge]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={s.badgeText}>99</Text>
      </View>
    );
  }
  return (
    <View style={[s.box, { backgroundColor: v.tint }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {Icon ? <Icon size={16} color={v.color} strokeWidth={2.4} /> : null}
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  box: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  badge: { backgroundColor: colors.success },
  badgeText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700', letterSpacing: -0.3 },
});
