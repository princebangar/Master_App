import React, { useEffect, useRef, useState } from 'react';
import { Animated, Modal, Pressable, StyleSheet, TouchableOpacity, View } from 'react-native';
import Switch from '../../components/MaterialSwitch';
import AppText from '../../components/AppText';
import { CirclePause, CircleCheck, Play, Zap } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { useMint } from '../../components/InvKit';
import { useRestaurant } from '../../context/RestaurantContext';
import { Skeleton } from '../../components/Skeleton';
import { fs, lh, fw } from '../../theme/typography';
import { useVocab } from '../../utils/vertical';
import { ToastOverlay } from '../../context/ToastContext';

const BREAKS = [
  { minutes: 15, label: '15 minutes' },
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
];

const clock = iso => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

/** "Taking Orders" card: the shop's open/closed switch, a timed pause and rush mode, right under the top bar on Home. */
export default function OnlineCard() {
  const { isQc } = useVocab();
  const { colors, isDark } = useTheme();
  const mint = useMint();
  const { profile, outlet, toggleOnline, toggleRushMode, pauseOrders, loadStatus } = useRestaurant();
  // Online but customers still cannot find it: not approved yet, or the outlet setup is not finished.
  const hiddenReason = profile.hiddenReason || (outlet?.loaded && !outlet.complete ? 'Finish setup to show to customers' : '');
  const online = profile.isOnline;
  const loading = loadStatus === 'loading';
  const [menu, setMenu] = useState(false);
  const pillTheme = { borderColor: isDark ? colors.border : '#CBD5E1', backgroundColor: isDark ? colors.surfaceLight : 'rgba(255,255,255,0.7)' };

  // A break ends by itself: re-check the clock so the card opens again without a tap.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!profile.pausedUntil) return undefined;
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, [profile.pausedUntil]);
  const paused = online && !!profile.pausedUntil && new Date(profile.pausedUntil).getTime() > now;

  const pulse = useRef(new Animated.Value(1)).current;
  const fade = useRef(new Animated.Value(0.7)).current;
  useEffect(() => {
    if (!online || paused) { pulse.setValue(1); fade.setValue(0); return undefined; }
    const loop = Animated.loop(Animated.parallel([
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.9, duration: 1200, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 0, useNativeDriver: true }),
      ]),
      Animated.sequence([
        Animated.timing(fade, { toValue: 0, duration: 1200, useNativeDriver: true }),
        Animated.timing(fade, { toValue: 0.7, duration: 0, useNativeDriver: true }),
      ]),
    ]));
    loop.start();
    return () => loop.stop();
  }, [online, paused, pulse, fade]);

  const live = online && !paused;
  const amber = isDark ? 'rgba(245,158,11,0.14)' : '#FEF3C7';
  const bg = paused ? amber : live ? mint.soft : (isDark ? 'rgba(148,163,184,0.12)' : '#F1F5F9');
  const edge = paused ? '#F59E0B' : live ? mint.line : colors.cardBorder;
  const title = paused ? '#B45309' : live ? mint.deep : colors.textSecondary;
  const sub = paused ? '#B45309' : live ? mint.main : colors.textMuted;

  return (
    <View style={[styles.card, { backgroundColor: bg, borderColor: edge }]}>
      {loading ? (
        <View style={styles.row}>
          <Skeleton width={150} height={34} radius={8} />
          <Skeleton width={44} height={24} radius={12} />
        </View>
      ) : (
        <View style={styles.row}>
          <TouchableOpacity
            style={styles.left}
            onPress={paused ? () => pauseOrders(0) : toggleOnline}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={paused ? 'Orders paused. Resume' : online ? 'Store online' : 'Store offline'}
          >
            <View style={styles.beaconWrap}>
              {live && <Animated.View style={[styles.beaconPulse, { backgroundColor: colors.success, transform: [{ scale: pulse }], opacity: fade }]} />}
              <View style={[styles.badge, { backgroundColor: paused ? '#F59E0B' : online ? colors.success : '#94A3B8' }]}>
                {paused ? <CirclePause color="#FFFFFF" size={18} /> : <CircleCheck color="#FFFFFF" size={18} />}
              </View>
            </View>
            <View style={{ flexShrink: 1 }}>
              <AppText style={[styles.title, { color: title }]} numberOfLines={1}>
                {paused ? 'Orders paused' : online ? 'Accepting orders' : isQc ? 'Store offline' : 'Outlet offline'}
              </AppText>
              <AppText style={[styles.sub, { color: sub }]} numberOfLines={1}>
                {paused ? `Back at ${clock(profile.pausedUntil)}` : online && hiddenReason ? hiddenReason : online ? `Your ${isQc ? 'store' : 'outlet'} is visible to customers` : 'Switch on to open'}
              </AppText>
            </View>
          </TouchableOpacity>

          {paused ? (
            <TouchableOpacity style={[styles.resume, { backgroundColor: colors.primary }]} onPress={() => pauseOrders(0)} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Resume orders now">
              <Play size={14} color="#FFFFFF" fill="#FFFFFF" />
              <AppText style={styles.resumeText}>Resume</AppText>
            </TouchableOpacity>
          ) : (
            <View style={styles.right}>
              <Switch
                value={online}
                onValueChange={toggleOnline}
                trackColor={{ false: isDark ? '#334155' : '#CBD5E1', true: colors.primary }}
                thumbColor="#FFFFFF"
              />
            </View>
          )}
        </View>
      )}

      {!loading && online && !paused && (
        <View style={styles.extras}>
          <TouchableOpacity style={[styles.pillBtn, pillTheme]} onPress={() => setMenu(true)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Pause orders for a while">
            <CirclePause size={14} color={colors.textSecondary} />
            <AppText style={[styles.rushText, { color: colors.textSecondary }]}>Pause</AppText>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.pillBtn, pillTheme, profile.isRushMode && { backgroundColor: isDark ? 'rgba(251, 191, 36, 0.18)' : '#FEF3C7', borderColor: '#F59E0B' }]}
            onPress={toggleRushMode}
            activeOpacity={0.8}
            accessibilityRole="switch"
            accessibilityState={{ checked: !!profile.isRushMode }}
            accessibilityLabel="Rush mode"
          >
            <Zap size={13} color={profile.isRushMode ? '#D97706' : colors.textSecondary} fill={profile.isRushMode ? '#D97706' : 'transparent'} />
            <AppText style={[styles.rushText, { color: profile.isRushMode ? (isDark ? '#FBBF24' : '#B45309') : colors.textSecondary }]}>{profile.isRushMode ? 'Rush +15m' : 'Rush'}</AppText>
          </TouchableOpacity>
        </View>
      )}

      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={styles.scrim} onPress={() => setMenu(false)}>
          <Pressable style={[styles.sheet, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]} onPress={() => {}}>
            <AppText style={[styles.sheetTitle, { color: colors.text }]}>Pause orders</AppText>
            <AppText style={[styles.sheetSub, { color: colors.textSecondary }]}>Customers cannot order until the break ends. It opens again by itself.</AppText>
            {BREAKS.map(b => (
              <TouchableOpacity
                key={b.minutes}
                style={[styles.option, { borderColor: colors.cardBorder }]}
                onPress={() => { setMenu(false); pauseOrders(b.minutes); }}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={`Pause for ${b.label}`}
              >
                <AppText style={[styles.optionText, { color: colors.text }]}>{b.label}</AppText>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.cancel} onPress={() => setMenu(false)} accessibilityRole="button" accessibilityLabel="Cancel">
              <AppText style={[styles.cancelText, { color: colors.textSecondary }]}>Cancel</AppText>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
        <ToastOverlay />
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 14 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  left: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  beaconWrap: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  beaconPulse: { position: 'absolute', width: 34, height: 34, borderRadius: 17 },
  badge: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: fs.cardTitle, fontWeight: fw.semibold, letterSpacing: -0.2 },
  sub: { fontSize: fs.label, fontWeight: fw.semibold, marginTop: 1 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  extras: { flexDirection: 'row', gap: 8, marginTop: 10 },
  pillBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 28, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: 'rgba(255,255,255,0.7)' },
  iconPill: { width: 30, height: 30, borderRadius: 9, borderWidth: 1.2, borderColor: '#CBD5E1', backgroundColor: 'rgba(255,255,255,0.7)', alignItems: 'center', justifyContent: 'center' },
  rush: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 9, borderRadius: 9, borderWidth: 1.2, borderColor: '#CBD5E1', backgroundColor: 'rgba(255,255,255,0.7)' },
  rushText: { fontSize: fs.label, fontWeight: fw.semibold },
  resume: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 16, borderRadius: 19 },
  resumeText: { color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  sheet: { borderRadius: 22, borderWidth: 1, padding: 20 },
  sheetTitle: { fontSize: fs.section, fontWeight: fw.semibold },
  sheetSub: { fontSize: fs.secondary, marginTop: 4, marginBottom: 12, lineHeight: lh.secondary },
  option: { height: 44, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  optionText: { fontSize: fs.body, fontWeight: fw.semibold },
  cancel: { height: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  cancelText: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
});
