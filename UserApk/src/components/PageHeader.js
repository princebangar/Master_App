import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, useThemedStyles } from '../theme';

/**
 * The soft accent-tinted header the Wishlist and Cart pages share: a gradient that fades into the page, two decorative discs, a bold title with
 * a small subtitle, an optional round `left` control (the back button) and an optional `right` control (a count pill, a Clear button).
 * Every colour comes from the theme, so the accent the customer chose (and dark mode) tints it.
 */
export default function PageHeader({ title, subtitle, left, right, style, Art }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  return (
    <View style={style}>
    <LinearGradient colors={[colors.primaryLight, colors.bg]} start={{ x: 0.1, y: 0 }} end={{ x: 0.6, y: 1 }} style={[s.wrap, Art && s.wrapArt, { paddingTop: insets.top + 12 }]}>
      {Art ? (
        <View style={s.art} pointerEvents="none">
          <Art size={96} color={colors.primary} strokeWidth={1.4} />
        </View>
      ) : null}
      <View style={[s.disc, s.discA, { backgroundColor: colors.primary }]} pointerEvents="none" />
      <View style={[s.disc, s.discB, { backgroundColor: colors.primary }]} pointerEvents="none" />
      <View style={s.row}>
        {left ? <View style={s.left}>{left}</View> : null}
        <View style={s.titles}>
          <Text style={s.title} numberOfLines={1} accessibilityRole="header">{title}</Text>
          {subtitle ? <Text style={s.sub} numberOfLines={1}>{subtitle}</Text> : null}
        </View>
        {right ? <View>{right}</View> : null}
      </View>
    </LinearGradient>
    {Art ? (
      <Svg width="100%" height={WAVE} viewBox="0 0 100 20" preserveAspectRatio="none" style={s.wave}>
        <Path d="M0 0 C 25 20, 55 -4, 100 14 L100 20 L0 20 Z" fill={colors.bg} />
      </Svg>
    ) : null}
    </View>
  );
}

const WAVE = 20;
const makeStyles = colors =>
  StyleSheet.create({
    wrap: { paddingHorizontal: 16, paddingBottom: 16, overflow: 'hidden' },
    wrapArt: { paddingBottom: 22 },
    art: { position: 'absolute', right: 150, bottom: 22, opacity: 0.32 },
    wave: { position: 'absolute', left: 0, right: 0, bottom: -1 },
    disc: { position: 'absolute', borderRadius: 999, opacity: 0.14 },
    discA: { width: 220, height: 220, top: -90, right: -60 },
    discB: { width: 150, height: 150, top: 40, left: -70 },
    row: { flexDirection: 'row', alignItems: 'center' },
    left: { marginRight: 12 },
    titles: { flex: 1 },
    title: { fontSize: 19, fontWeight: '600', color: colors.text },
    sub: { fontSize: 11, color: colors.textSecondary, marginTop: 2 },
  });
