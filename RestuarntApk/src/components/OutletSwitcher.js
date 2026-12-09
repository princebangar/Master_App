import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Image, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Switch, TouchableOpacity, View } from 'react-native';
import { Alert } from './AppAlert';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, LayoutGrid, MapPin, Plus, Trash2 } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { API_URL } from '../config';
import { Skeleton } from './Skeleton';
import AddOutletSheet from './AddOutletSheet';
import { fs, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';

// The server hands back a stored path like /api/v1/files/...; the phone needs the full address.
const imageUri = v => {
  const u = typeof v === 'string' ? v : v?.url || '';
  return u.startsWith('/') ? `${API_URL.replace(/\/api\/v1\/?$/, '')}${u}` : u;
};

const initials = name => (name || 'RS').split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase();

/** What the row says about an outlet: live / paused for an approved one, and why the others cannot be opened. */
const statusOf = (o, colors) => {
  if (o.status === 'pending') return { label: 'Pending approval', color: colors.warning, bg: colors.warningLight };
  if (o.status === 'rejected') return { label: 'Not approved', color: colors.danger, bg: colors.dangerLight };
  return o.isAcceptingOrders
    ? { label: 'Online', color: colors.success, bg: colors.successLight }
    : { label: 'Offline', color: colors.danger, bg: colors.dangerLight };
};

/** Bottom sheet from the name at the top: every outlet on the owner's phone; tapping one opens it, and the whole app follows. */
export default function OutletSwitcher({ visible, onClose }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { outlets, profile, switchToOutlet, switchingOutlet, loadStatus, deleteOutlet, setOutletOnline, viewAll, setViewAll, outletsSummary } = useRestaurant();
  const [adding, setAdding] = useState(false);

  // Drag the handle / title down to close: the sheet follows the finger, then either flies off or springs back.
  const dragY = useRef(new Animated.Value(0)).current;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => { if (visible) dragY.setValue(0); }, [visible, dragY]);
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
    onPanResponderMove: (_, g) => { if (g.dy > 0) dragY.setValue(g.dy); },
    onPanResponderRelease: (_, g) => {
      if (g.dy > 90 || g.vy > 0.8) {
        Animated.timing(dragY, { toValue: 700, duration: 160, useNativeDriver: true }).start(() => closeRef.current());
      } else {
        Animated.spring(dragY, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
      }
    },
    onPanResponderTerminate: () => Animated.spring(dragY, { toValue: 0, useNativeDriver: true }).start(),
  }), [dragY]);

  const pickAll = () => { setViewAll(true); onClose(); };

  const pick = async o => {
    if (switchingOutlet) return;
    if (o.current) { setViewAll(false); onClose(); return; }
    if (!o.canSwitch) return;
    const ok = await switchToOutlet(o.id);
    if (ok) onClose();
  };

  const confirmRemove = o => {
    const title = o.outletName && !o.name.includes(o.outletName) ? `${o.name} · ${o.outletName}` : o.name;
    Alert.alert(
      o.status === 'approved' ? 'Remove this outlet?' : 'Withdraw this outlet?',
      `${title} will be taken off your account. Its past orders stay in your records.`,
      [
        { text: 'Keep it', style: 'cancel' },
        { text: o.status === 'approved' ? 'Remove' : 'Withdraw', style: 'destructive', onPress: () => deleteOutlet(o.id) },
      ],
    );
  };

  // Until the list has answered, the open outlet is already known from the profile.
  const rows = outlets.length
    ? outlets
    : profile.id
      ? [{ id: profile.id, name: profile.name, outletName: '', area: '', city: '', status: profile.status || 'approved', isAcceptingOrders: profile.isOnline, profileImage: profile.logo, current: true, canSwitch: true }]
      : [];

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
      <Animated.View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 8, transform: [{ translateY: dragY }] }]}>
        <View {...pan.panHandlers} accessibilityLabel="Drag down to close">
          <View style={styles.grabArea}><View style={styles.grab} /></View>
          <View style={styles.titleRow}>
            <AppText style={styles.title}>Your Outlets</AppText>
            {outlets.length > 0 && <AppText style={styles.count}>{outlets.length}</AppText>}
          </View>
          <AppText style={styles.sub}>Tap an outlet to open it (its details, menu and orders). The switch sets it online or offline.</AppText>
        </View>

        <ScrollView style={styles.list} contentContainerStyle={{ gap: 10 }} showsVerticalScrollIndicator={false}>
          {outlets.length > 1 && (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={pickAll}
              style={[styles.row, viewAll && styles.rowCurrent]}
              accessibilityRole="button"
              accessibilityState={{ selected: viewAll }}
              accessibilityLabel={`All outlets, overall view${viewAll ? ', showing now' : ''}`}
            >
              <View style={[styles.avatar, { backgroundColor: colors.primaryLight }]}>
                <LayoutGrid color={colors.primary} size={20} />
              </View>
              <View style={{ flex: 1 }}>
                <AppText style={styles.rowTitle}>All outlets</AppText>
                <AppText style={styles.where} numberOfLines={1}>
                  {outletsSummary.totals ? `${outletsSummary.totals.open} of ${outletsSummary.totals.outlets} open · ${outletsSummary.totals.ordersToday} orders today` : 'Overall view across every outlet'}
                </AppText>
              </View>
              {viewAll && (
                <View style={[styles.check, { backgroundColor: colors.primary }]}>
                  <Check color="#FFFFFF" size={12} strokeWidth={3} />
                </View>
              )}
            </TouchableOpacity>
          )}
          {loadStatus === 'loading' && !rows.length
            ? [0, 1, 2].map(i => (
                <View key={i} style={styles.row}>
                  <Skeleton width={44} height={44} radius={radius.md} />
                  <View style={{ flex: 1, gap: 6 }}>
                    <Skeleton width="60%" height={14} radius={4} />
                    <Skeleton width="40%" height={11} radius={4} />
                  </View>
                  <Skeleton width={64} height={22} radius={radius.pill} />
                </View>
              ))
            : rows.map(o => {
                const st = statusOf(o.current ? { ...o, isAcceptingOrders: profile.isOnline !== false } : o, colors);
                const title = o.outletName && !o.name.includes(o.outletName) ? `${o.name} · ${o.outletName}` : o.name;
                const where = [o.area, o.city].filter(Boolean).join(', ');
                const disabled = !o.canSwitch && !o.current;
                const approved = o.status === 'approved';
                // The open outlet's live state is the profile's, whatever the list last said.
                const accepting = o.current ? profile.isOnline !== false : o.isAcceptingOrders !== false;
                return (
                  <View key={o.id} style={[styles.row, o.current && !viewAll && styles.rowCurrent]}>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    disabled={disabled || switchingOutlet}
                    onPress={() => pick(o)}
                    style={[styles.rowMain, disabled && { opacity: 0.6 }]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: !!o.current, disabled }}
                    accessibilityLabel={`${title}, ${st.label}${o.current ? ', open now' : ''}`}
                  >
                    {o.profileImage ? (
                      <Image source={{ uri: imageUri(o.profileImage) }} style={styles.avatarImg} />
                    ) : (
                      <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
                        <AppText style={styles.avatarText}>{initials(o.name)}</AppText>
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <AppText style={styles.rowTitle} numberOfLines={2}>{title}</AppText>
                      <View style={styles.whereRow}>
                        <View style={[styles.chip, { backgroundColor: st.bg }]}>
                          <AppText style={[styles.chipText, { color: st.color }]}>{st.label}</AppText>
                        </View>
                        {!!where && (
                          <>
                            <MapPin color={colors.textMuted} size={11} />
                            <AppText style={styles.where} numberOfLines={1}>{where}</AppText>
                          </>
                        )}
                      </View>
                    </View>
                    {o.current && !viewAll && (
                      <View style={[styles.check, { backgroundColor: colors.primary }]}>
                        <Check color="#FFFFFF" size={12} strokeWidth={3} />
                      </View>
                    )}
                  </TouchableOpacity>
                  <View style={styles.actions}>
                    {approved && (
                      <Switch
                        value={accepting}
                        onValueChange={v => setOutletOnline(o.id, v)}
                        trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                        thumbColor={accepting ? colors.success : colors.textMuted}
                        accessibilityLabel={`${title} ${accepting ? 'online' : 'offline'}`}
                      />
                    )}
                    {!o.current && (
                      <TouchableOpacity onPress={() => confirmRemove(o)} style={styles.trash} accessibilityRole="button" accessibilityLabel={`Remove ${title}`}>
                        <Trash2 color={colors.danger} size={18} />
                      </TouchableOpacity>
                    )}
                  </View>
                  </View>
                );
              })}
        </ScrollView>

        <TouchableOpacity style={styles.add} onPress={() => setAdding(true)} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Add an outlet">
          <Plus color={colors.primary} size={18} />
          <AppText style={styles.addText}>Add outlet</AppText>
        </TouchableOpacity>

        {switchingOutlet && (
          <View style={styles.busy}>
            <ActivityIndicator color={colors.primary} />
            <AppText style={styles.busyText}>Opening outlet…</AppText>
          </View>
        )}
      </Animated.View>
      <AddOutletSheet visible={adding} onClose={() => setAdding(false)} />
      <ToastOverlay />
    </Modal>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
    sheet: {
      position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '75%',
      backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
      paddingHorizontal: 16, paddingTop: 10,
    },
    grabArea: { alignSelf: 'stretch', alignItems: 'center', paddingTop: 2, paddingBottom: 14 },
    grab: { width: 40, height: 4, borderRadius: 2, backgroundColor: colors.cardBorder },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    title: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
    count: {
      color: colors.primary, backgroundColor: colors.primaryLight, fontSize: fs.secondary, fontWeight: fw.semibold,
      paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden',
    },
    sub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, marginBottom: 14 },
    list: { flexGrow: 0 },
    row: {
      flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: radius.lg,
      backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.cardBorder,
    },
    rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
    actions: { alignItems: 'center', gap: 2 },
    trash: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    add: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, marginTop: 14,
      borderRadius: radius.lg, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.primaryLight,
    },
    addText: { color: colors.primary, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    rowCurrent: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
    avatar: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
    avatarImg: { width: 44, height: 44, borderRadius: radius.md, backgroundColor: colors.surfaceLight },
    avatarText: { color: '#FFFFFF', fontSize: fs.section, fontWeight: fw.semibold },
    rowTitle: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    whereRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 5 },
    where: { color: colors.textSecondary, fontSize: fs.secondary, flexShrink: 1 },
    chip: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: radius.pill },
    chipText: { fontSize: fs.label, fontWeight: fw.semibold },
    check: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    busy: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingTop: 14 },
    busyText: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
  });
