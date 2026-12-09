import React, { useEffect, useState } from 'react';
import { Image, View, StyleSheet } from 'react-native';
import { fs, lh, fw } from '../../theme/typography';
import AppText from '../../components/AppText';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme';
import { Leaves, mix } from './Decor';

const STRIPES = 7;

/** A little shop front: striped scalloped awning over a counter with a steaming bowl. Drawn in SVG in theme tints, so no image file. */
function ShopIllustration({ width, accent }) {
  const w = 280;
  const h = 170;
  const sw = w / STRIPES;
  const cream = mix(accent, 0.94);
  const pale = mix(accent, 0.8);
  const soft = mix(accent, 0.55);
  const mid = mix(accent, 0.25);
  const deep = mix(accent, -0.35);
  return (
    <Svg width={width} height={(width * h) / w} viewBox={`0 0 ${w} ${h}`}>
      {/* soft ground shadow */}
      <Ellipse cx={140} cy={160} rx={110} ry={7} fill="rgba(0,0,0,0.16)" />
      {/* shop body */}
      <Rect x={22} y={62} width={236} height={96} rx={10} fill={cream} />
      <Rect x={22} y={62} width={236} height={96} rx={10} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth={2} />
      {/* window */}
      <Rect x={40} y={86} width={120} height={58} rx={8} fill={pale} />
      <Rect x={40} y={86} width={120} height={58} rx={8} fill="none" stroke={soft} strokeWidth={2} />
      {/* bowl + steam in the window */}
      <Path d="M82 120 h36 a18 18 0 0 1 -18 18 a18 18 0 0 1 -18 -18 z" fill={accent} />
      <Rect x={78} y={117} width={44} height={5} rx={2.5} fill={deep} />
      <Path d="M92 110 q-5 -7 0 -13 M100 110 q-5 -7 0 -13 M108 110 q-5 -7 0 -13" stroke={mid} strokeWidth={3} strokeLinecap="round" fill="none" />
      {/* door */}
      <Rect x={180} y={86} width={58} height={72} rx={8} fill={mid} />
      <Rect x={186} y={92} width={46} height={30} rx={5} fill={cream} />
      <Circle cx={226} cy={132} r={3} fill={cream} />
      {/* awning */}
      <G>
        {Array.from({ length: STRIPES }).map((_, i) => (
          <G key={i}>
            <Rect x={i * sw} y={30} width={sw + 0.5} height={34} fill={i % 2 ? '#FFFFFF' : accent} />
            <Path
              d={`M${i * sw} 64 a${sw / 2} ${sw / 2} 0 0 0 ${sw} 0 z`}
              fill={i % 2 ? '#FFFFFF' : accent}
            />
          </G>
        ))}
        <Rect x={0} y={24} width={w} height={8} rx={4} fill={deep} />
      </G>
      {/* sign */}
      <Rect x={96} y={4} width={88} height={22} rx={11} fill="#FFFFFF" />
      <Circle cx={112} cy={15} r={4} fill={accent} />
      <Rect x={122} y={11} width={50} height={8} rx={4} fill={soft} />
    </Svg>
  );
}

/**
 * Banner in the theme colour used on the signed-out screens. With `imageUrl` (set by the admin in Master settings)
 * the picture fills it and fades into the theme colour; without one, or if it fails to load, the shop illustration is drawn.
 * `minHeight` is the height of the whole banner; `overlap` is how much of its bottom the content below covers.
 * `compact` is the short form (the code screen) so the form stays above the keyboard.
 */
function Hero({ compact = false, width = 300, title, subtitle, imageUrl = '', localImage = null, left = false, Icon = null, minHeight = 0, overlap = 28, leaves = false, imageOffset = 0, rounded = false }) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [broken, setBroken] = useState(false);
  const [box, setBox] = useState(null); // the banner's own size: a bundled picture is drawn at exactly this size, so it is never scaled up past the banner
  useEffect(() => setBroken(false), [imageUrl]);
  const showImage = !!localImage || (!!imageUrl && !broken); // `localImage` (a bundled picture) wins over the admin's `imageUrl`
  const illW = compact ? Math.min(width * 0.42, 150) : Math.min(width * 0.64, 240);
  const deep = mix(colors.primaryDark, -0.2);
  return (
    <LinearGradient
      colors={[mix(colors.primary, 0.3), colors.primary, deep]}
      locations={[0, 0.45, 1]}
      onLayout={e => { const { width: w, height: h } = e.nativeEvent.layout; setBox(b => (b && b.w === w && b.h === h ? b : { w, h })); }}
      style={[
        styles.hero,
        { paddingTop: insets.top + 14, paddingBottom: overlap + 18, minHeight },
        rounded && styles.rounded,
        left && styles.left,
      ]}
    >
      {/* imageOffset lowers the picture: a taller box (cropped by the hero) moves a centred cover image down by half the extra. */}
      {showImage && (
        <Image
          source={localImage || { uri: imageUrl }}
          style={localImage && box ? { position: 'absolute', left: 0, top: 0, width: box.w, height: box.h } : [StyleSheet.absoluteFill, imageOffset ? { bottom: -imageOffset * 2 } : null]}
          resizeMode="cover"
          fadeDuration={0}
          onError={() => setBroken(true)}
        />
      )}
      {/* Dark at the top (status bar icons), the theme colour at the bottom, so the title stays readable over any picture. */}
      {showImage && (
        <LinearGradient
          colors={['rgba(0,0,0,0.42)', 'rgba(0,0,0,0.05)', `${deep}B8`, `${deep}F5`]}
          locations={left ? [0, 0.22, 0.8, 1] : [0, 0.26, 0.64, 1]}
          style={StyleSheet.absoluteFill}
        />
      )}
      {!showImage && <View style={[styles.blob, { width: 220, height: 220, top: -70, right: -60 }]} />}
      {!showImage && <View style={[styles.blob, { width: 150, height: 150, bottom: -50, left: -40 }]} />}
      {leaves && !compact && <Leaves color={colors.primary} side="left" bottom={overlap - 22} />}
      {leaves && !compact && <Leaves color={colors.primary} side="right" bottom={overlap - 22} />}
      <View style={styles.top}>
        {!showImage && <ShopIllustration width={illW} accent={colors.primary} />}
      </View>
      {!!Icon && <Icon color="#fff" size={44} strokeWidth={1.8} style={styles.icon} />}
      {!!title && <AppText style={[styles.title, left && styles.titleLeft]}>{title}</AppText>}
      {!!subtitle && <AppText style={[styles.subtitle, left && styles.subtitleLeft]}>{subtitle}</AppText>}
      <View style={[styles.bar, left && styles.barLeft, { backgroundColor: mix(colors.primary, 0.4) }]} />
    </LinearGradient>
  );
}

// The banner only changes with its own props: typing in a field of the screen below it does not redraw the picture, gradient and shapes.
export default React.memo(Hero);

const styles = StyleSheet.create({
  hero: { alignItems: 'center', paddingHorizontal: 24, overflow: 'hidden' },
  rounded: { borderBottomLeftRadius: 36, borderBottomRightRadius: 36 },
  blob: { position: 'absolute', borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.12)' },
  top: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  title: { color: '#fff', fontSize: fs.amount, lineHeight: lh.amount, fontWeight: fw.bold, marginTop: 10, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.45)', textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } },
  subtitle: { color: 'rgba(255,255,255,0.95)', fontSize: fs.label, lineHeight: lh.label, marginTop: 6, maxWidth: 290, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.45)', textShadowRadius: 5, textShadowOffset: { width: 0, height: 1 } },
  left: { alignItems: 'stretch' },
  icon: { marginBottom: 6 },
  titleLeft: { fontSize: 28, lineHeight: 34, textAlign: 'left' },
  subtitleLeft: { textAlign: 'left', maxWidth: '100%', fontSize: fs.secondary, lineHeight: lh.secondary },
  barLeft: { alignSelf: 'center' },
  bar: { width: 46, height: 4, borderRadius: 2, marginTop: 12 },
});
