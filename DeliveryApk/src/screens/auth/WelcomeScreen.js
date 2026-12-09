import React, { useEffect, useState } from 'react';
import { Image, StatusBar, StyleSheet, View, useWindowDimensions } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, Clock, Wallet, Zap } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import ThemeToggle from '../../components/ThemeToggle';
import { useAppConfig } from '../../context/AppConfigContext';
import { RiderIllustration } from './Hero';

const DEFAULT_PERKS = [
  { icon: Wallet, label: 'Weekly payouts' },
  { icon: Clock, label: 'Your own hours' },
  { icon: Zap, label: 'Food, Grocery, Rides' },
];
const ICONS = [Wallet, Clock, Zap];
const DEFAULT_LINE = 'Deliver food and groceries, or drive rides and parcels, in your area. Go online when you are free and get paid for every trip.';

/** The first screen: the admin's welcome picture covers the whole screen, with the pitch and the way in over it. */
export default function WelcomeScreen({ onStart }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { welcomeImageUrl, loginImageUrl, tagline, welcomeTitle, welcomeSubtitle, welcomePerks } = useAppConfig();
  const perks = Array.isArray(welcomePerks) && welcomePerks.length ? welcomePerks.slice(0, 3).map((label, i) => ({ icon: ICONS[i], label })) : DEFAULT_PERKS;
  const imageUrl = welcomeImageUrl || loginImageUrl || '';
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [imageUrl]);
  const showImage = Boolean(imageUrl) && !broken;

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
      <LinearGradient colors={[colors.primary, colors.primaryDark, '#0B1020']} start={{ x: 0.1, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
      {showImage ? (
        <Image source={{ uri: imageUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(true)} />
      ) : (
        <View style={[StyleSheet.absoluteFill, { alignItems: 'center', paddingTop: insets.top + space.x5 }]}>
          <View style={styles.blob} />
          <RiderIllustration width={Math.min(width * 0.92, 380)} />
        </View>
      )}
      <LinearGradient
        colors={['rgba(0,0,0,0.55)', 'rgba(0,0,0,0)', 'rgba(0,0,0,0.55)', 'rgba(0,0,0,0.92)']}
        locations={[0, 0.25, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />

      <View style={[styles.top, { top: insets.top + space.sm }]}>
        <View style={styles.brand}>
          <View style={[styles.dot, { backgroundColor: colors.primary }]} />
          <AppText variant="smallStrong" color="#FFFFFF">Aodo Delivery</AppText>
        </View>
        <ThemeToggle style={{ backgroundColor: 'rgba(255,255,255,0.22)' }} />
      </View>

      <View style={[styles.content, { paddingBottom: insets.bottom + space.xl }]}>
        <AppText variant="h1" color="#FFFFFF" style={styles.title}>{welcomeTitle || tagline || 'Deliver. Earn. Repeat.'}</AppText>
        <AppText variant="body" color="rgba(255,255,255,0.88)" style={{ marginTop: space.sm }}>
          {welcomeSubtitle || DEFAULT_LINE}
        </AppText>

        <View style={styles.perks}>
          {perks.map(p => (
            <View key={p.label} style={styles.perk}>
              <p.icon size={15} color="#FFFFFF" strokeWidth={2.2} />
              <AppText variant="caption" color="#FFFFFF" style={{ marginLeft: space.xs }}>{p.label}</AppText>
            </View>
          ))}
        </View>

        <Button title="Get started" icon={ArrowRight} onPress={onStart} style={{ marginTop: space.xl }} />
        <AppText variant="small" color="rgba(255,255,255,0.85)" style={{ textAlign: 'center', marginTop: space.md }} onPress={onStart} accessibilityRole="button">
          Already a partner? <AppText variant="smallStrong" color="#FFFFFF" onPress={onStart} style={{ textDecorationLine: 'underline' }}>Log in</AppText>
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B1020' },
  blob: { position: 'absolute', top: '12%', width: 300, height: 300, borderRadius: 150, backgroundColor: 'rgba(255,255,255,0.10)' },
  top: { position: 'absolute', left: space.lg, right: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: radius.pill, paddingVertical: space.sm, paddingHorizontal: space.md },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: space.sm },
  content: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: space.xl },
  title: { fontSize: 38, lineHeight: 44 },
  perks: { flexDirection: 'row', flexWrap: 'wrap', marginTop: space.lg },
  perk: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: radius.pill, paddingVertical: space.xs + 2, paddingHorizontal: space.md, marginRight: space.sm, marginBottom: space.sm },
});
