import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Pressable from '../../components/Pressable';
import ThemeToggle from '../../components/ThemeToggle';

/** A rider on a scooter with a delivery box, drawn in SVG (no image file). Shown when the admin has set no picture. */
export function RiderIllustration({ width }) {
  const w = 260;
  const h = 150;
  return (
    <Svg width={width} height={(width * h) / w} viewBox={`0 0 ${w} ${h}`}>
      <Ellipse cx={130} cy={140} rx={104} ry={7} fill="rgba(0,0,0,0.18)" />
      <Rect x={10} y={136} width={26} height={3} rx={1.5} fill="rgba(255,255,255,0.45)" />
      <Rect x={226} y={136} width={22} height={3} rx={1.5} fill="rgba(255,255,255,0.45)" />
      {/* delivery box on the back */}
      <Rect x={40} y={50} width={52} height={46} rx={8} fill="#FFFFFF" />
      <Rect x={40} y={50} width={52} height={12} rx={6} fill="rgba(0,0,0,0.12)" />
      <Path d="M54 74 h24 M54 82 h16" stroke="rgba(0,0,0,0.25)" strokeWidth={3} strokeLinecap="round" />
      {/* scooter body */}
      <Path d="M70 112 h96 a10 10 0 0 0 10 -10 v-6 h-30 l-12 -30 h-14 l6 30 h-56 z" fill="#FFFFFF" opacity={0.95} />
      <Path d="M150 66 h22 l14 30 h-26 z" fill="rgba(255,255,255,0.8)" />
      <Rect x={160} y={44} width={5} height={26} rx={2.5} fill="#FFFFFF" />
      <Rect x={152} y={40} width={22} height={6} rx={3} fill="#FFFFFF" />
      {/* rider */}
      <Circle cx={118} cy={42} r={12} fill="#FFFFFF" />
      <Path d="M106 42 a12 12 0 0 1 24 0 z" fill="rgba(0,0,0,0.22)" />
      <Rect x={106} y={56} width={26} height={34} rx={10} fill="rgba(255,255,255,0.92)" />
      <Path d="M130 66 l26 -12" stroke="#FFFFFF" strokeWidth={7} strokeLinecap="round" />
      <Path d="M112 88 l4 24" stroke="#FFFFFF" strokeWidth={8} strokeLinecap="round" />
      {/* wheels */}
      <G>
        <Circle cx={72} cy={118} r={17} fill="#1F2937" />
        <Circle cx={72} cy={118} r={7} fill="#FFFFFF" />
        <Circle cx={184} cy={118} r={17} fill="#1F2937" />
        <Circle cx={184} cy={118} r={7} fill="#FFFFFF" />
      </G>
    </Svg>
  );
}

/**
 * The coloured banner at the top of every sign-in screen. With `imageUrl` (set by the admin in Master settings) the picture
 * fills it; with none, or if it fails to load, the rider illustration is drawn. `icon` replaces the illustration with a status
 * icon (under review / not approved). `compact` is the shorter banner for the code and status screens.
 */
export default function Hero({ imageUrl = '', title, subtitle, compact = false, icon: Icon, onBack, width = 320 }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [imageUrl]);
  const showImage = Boolean(imageUrl) && !broken;
  const top = insets.top + space.x3 + space.sm;
  const bottom = compact ? space.x4 : space.x5 + space.sm;
  const art = compact ? Math.min(width * 0.5, 170) : Math.min(width * 0.74, 250);
  return (
    <View>
      <LinearGradient
        colors={[colors.primary, colors.primary, colors.primaryDark]}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={[styles.hero, { paddingTop: top, paddingBottom: bottom }, showImage && { minHeight: top + bottom + (compact ? 120 : 190) }]}
      >
        {showImage ? <Image source={{ uri: imageUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(true)} /> : null}
        {showImage ? (
          <LinearGradient
            colors={['rgba(0,0,0,0.45)', 'rgba(0,0,0,0.08)', 'rgba(0,0,0,0.30)', 'rgba(0,0,0,0.72)']}
            locations={[0, 0.28, 0.55, 1]}
            style={StyleSheet.absoluteFill}
          />
        ) : (
          <>
            <View style={[styles.blob, { width: 220, height: 220, top: -70, right: -60 }]} />
            <View style={[styles.blob, { width: 150, height: 150, bottom: -50, left: -40 }]} />
          </>
        )}
        {!showImage && Icon ? (
          <View style={styles.iconDisc}><Icon size={40} color={colors.white} strokeWidth={1.8} /></View>
        ) : null}
        {!showImage && !Icon ? <RiderIllustration width={art} /> : null}
        {showImage ? <View style={{ flex: 1 }} /> : null}
        {title ? <AppText variant="h1" color="#FFFFFF" style={[styles.title, styles.shadow]}>{title}</AppText> : null}
        {subtitle ? <AppText variant="small" color="rgba(255,255,255,0.95)" style={[styles.subtitle, styles.shadow]}>{subtitle}</AppText> : null}
      </LinearGradient>
      {onBack ? (
        <Pressable accessibilityLabel="Go back" onPress={onBack} style={[styles.round, { left: space.lg, top: insets.top + space.sm }]}>
          <ArrowLeft size={22} color="#FFFFFF" />
        </Pressable>
      ) : null}
      <ThemeToggle style={{ position: 'absolute', right: space.lg, top: insets.top + space.sm, backgroundColor: 'rgba(255,255,255,0.22)' }} />
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', paddingHorizontal: space.xxl, borderBottomLeftRadius: 36, borderBottomRightRadius: 36, overflow: 'hidden' },
  blob: { position: 'absolute', borderRadius: radius.pill, backgroundColor: 'rgba(255,255,255,0.12)' },
  iconDisc: { width: 84, height: 84, borderRadius: 42, backgroundColor: 'rgba(255,255,255,0.22)', alignItems: 'center', justifyContent: 'center', marginTop: space.xs },
  title: { marginTop: space.lg, textAlign: 'center' },
  subtitle: { marginTop: space.xs, textAlign: 'center' },
  shadow: { textShadowColor: 'rgba(0,0,0,0.4)', textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } },
  round: { position: 'absolute', width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.22)', alignItems: 'center', justifyContent: 'center' },
});
