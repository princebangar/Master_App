import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { G, Path } from 'react-native-svg';
import AppText from '../../components/AppText';
import LoadingDots, { busyBase } from '../../components/LoadingDots';
import { useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';

/** Shared decorations of the signed-out screens. Every colour comes from the theme, so the admin's brand colour drives them. */

/** A #rrggbb colour moved towards white (k > 0) or black (k < 0). */
export const mix = (hex, k) => {
  const to = k > 0 ? 255 : 0;
  const t = Math.abs(k);
  return `#${[1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(c + (to - c) * t).toString(16).padStart(2, '0');
  }).join('')}`;
};

/** The soft coloured waves along the bottom of a screen or sheet. Decoration only: it never takes a touch. */
function WavesBase({ left, right, height = 64 }) {
  return (
    <View pointerEvents="none" style={[styles.waves, { height }]}>
      <Svg width="100%" height="100%" viewBox="0 0 360 64" preserveAspectRatio="none">
        <Path d="M0 18 C44 8 68 46 124 50 C158 53 180 60 190 64 L0 64 Z" fill={left} opacity={0.16} />
        <Path d="M0 40 C40 30 70 56 118 64 L0 64 Z" fill={left} opacity={0.16} />
        <Path d="M360 14 C312 6 292 44 238 48 C202 51 178 60 164 64 L360 64 Z" fill={right} opacity={0.16} />
        <Path d="M360 38 C322 30 290 58 244 64 L360 64 Z" fill={right} opacity={0.14} />
      </Svg>
    </View>
  );
}

const LEAF = 'M0 0 C-26 -18 -30 -58 0 -92 C30 -58 26 -18 0 0 Z';

/** A small bunch of leaves for a bottom corner of the login banner. */
function LeavesBase({ color, side = 'left', bottom = 0 }) {
  const light = mix(color, 0.45);
  const mid = mix(color, 0.2);
  return (
    <View pointerEvents="none" style={[styles.leaves, { bottom }, side === 'left' ? { left: 0 } : { right: 0, transform: [{ scaleX: -1 }] }]}>
      <Svg width={96} height={132} viewBox="0 0 96 132">
        <G transform="translate(6 130) rotate(8)"><Path d={LEAF} fill={mid} /></G>
        <G transform="translate(8 132) rotate(48) scale(0.9)"><Path d={LEAF} fill={light} /></G>
        <G transform="translate(4 128) rotate(-18) scale(0.7)"><Path d={LEAF} fill={color} /></G>
      </Svg>
    </View>
  );
}

function IconCircleBase({ size = 46, bg, children, style }) {
  return <View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }, style]}>{children}</View>;
}

function DragHandleBase() {
  const { colors } = useTheme();
  return <View style={[styles.handle, { backgroundColor: colors.border }]} />;
}

/** The gradient action button. While `loading` it shows a spinner and ignores taps, so a double tap sends once. */
// Pure drawings: memoised, so typing in a field on the same screen does not redraw them.
export const Waves = React.memo(WavesBase);
export const Leaves = React.memo(LeavesBase);
export const IconCircle = React.memo(IconCircleBase);
export const DragHandle = React.memo(DragHandleBase);

export function GradientButton({ title, loadingTitle, onPress, loading, noSpinner, disabled, color, icon: Icon, trailingIcon: Trailing, compact, style }) {
  const off = !!disabled || !!loading;
  return (
    <TouchableOpacity
      activeOpacity={0.85}
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ busy: !!loading, disabled: off }}
      style={[disabled && !loading && styles.off, style]}
    >
      <LinearGradient
        colors={[mix(color, 0.16), color, mix(color, -0.18)]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.btn, compact ? styles.btnCompact : styles.btnBig]}
      >
        {!loading && !!Icon && <Icon color="#fff" size={compact ? 14 : 18} />}
        <AppText numberOfLines={1} style={[styles.btnText, { fontSize: compact ? fs.label : fs.secondary }]}>{loading ? <>{busyBase(loadingTitle || title)}<LoadingDots /></> : title}</AppText>
        {!loading && !!Trailing && <Trailing color="#fff" size={compact ? 14 : 18} />}
      </LinearGradient>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  waves: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  leaves: { position: 'absolute' },
  handle: { alignSelf: 'center', width: 42, height: 5, borderRadius: 3 },
  off: { opacity: 0.55 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  btnBig: { borderRadius: 16, minHeight: 50, paddingHorizontal: 18 },
  btnCompact: { borderRadius: 999, minHeight: 38, paddingHorizontal: 10, gap: 5 },
  btnText: { color: '#fff', fontWeight: fw.semibold },
});
