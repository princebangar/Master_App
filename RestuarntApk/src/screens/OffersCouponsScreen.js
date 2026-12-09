import React, { useState, useMemo, useRef, useEffect } from 'react';
import AddFab from '../components/AddFab';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { Alert } from '../components/AppAlert';
import Switch from '../components/MaterialSwitch';
import { fs, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { Gift, Flame, Percent, Trash2, AlertCircle } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import CouponSheet from '../components/CouponSheet';

/** The server's row names the dish by id only; the name comes from this restaurant's own menu. */
const bogoLine = (o, menu) => {
  const buy = o?.buyQty || 1;
  const get = o?.getQty || 1;
  const dish = menu.find(i => String(i.id) === String(o?.itemId))?.name;
  return `Buy ${buy} Get ${get} Free${dish ? ` on ${dish}` : ''}`;
};
const freebieLine = t => `Free ${t?.rewardName || 'reward'} on orders above ₹${t?.minOrderValue ?? 0}`;

export default function OffersCouponsScreen() {
  const { colors, headerGradient } = useTheme();
  const navy = headerGradient?.[0] || '#062C2B';
  const styles = useMemo(() => createStyles(colors, navy), [colors, navy]);
  const { coupons, offers, menuItems, sections, reloadSection, toggleCoupon, removeCoupon, setPromoActive } = useRestaurant();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tab, setTab] = useState('offers'); // offers | coupons
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState({});
  const busyRef = useRef({});

  const state = sections?.promos;
  const isLoading = state === 'loading';
  const isError = state === 'error';
  const list = coupons || [];
  const bogo = offers?.bogo || { isActive: false, offers: [] };
  const freebie = offers?.freebie || { isActive: false, tiers: [] };

  // read again on every open: an offer made in the web panel since the last visit shows without a pull
  useEffect(() => { reloadSection?.promos?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onRefresh = async () => {
    setRefreshing(true);
    try { await reloadSection.promos(); } finally { setRefreshing(false); }
  };

  const guard = async (key, fn) => {
    if (busyRef.current[key]) return;
    busyRef.current[key] = true;
    setBusy(b => ({ ...b, [key]: true }));
    try { await fn(); } finally {
      busyRef.current[key] = false;
      setBusy(b => ({ ...b, [key]: false }));
    }
  };

  const confirmDelete = cpn => {
    Alert.alert('Delete coupon?', `${cpn.code} will be removed. If customers already used it, pause it instead.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => guard(`del-${cpn.id}`, async () => {
          const ok = await removeCoupon(cpn.id);
          if (ok === false) Alert.alert('Not deleted', 'A coupon that customers have already used cannot be deleted. Pause it instead.');
        }),
      },
    ]);
  };

  const statusOf = cpn => (cpn.expired ? { label: 'Expired', color: colors.textMuted, bg: colors.cardBg }
    : cpn.status === 'paused' || !cpn.isActive ? { label: 'Paused', color: colors.warning || colors.danger, bg: colors.cardBg }
    : { label: 'Active', color: colors.success, bg: colors.successLight });

  const renderPromo = ({ key, title, Icon, iconColor, iconBg, active, lines, empty, trackOn, thumbOn }) => (
    <View style={styles.specialDealCard}>
      <View style={[styles.dealIconBox, { backgroundColor: iconBg }]}>
        <Icon color={iconColor} size={22} />
      </View>
      <View style={{ flex: 1, marginLeft: 12, paddingRight: 8 }}>
        <AppText style={styles.dealTitle}>{title}</AppText>
        {lines.length ? lines.map((l, i) => <AppText key={i} style={styles.dealDesc}>{l}</AppText>) : <AppText style={styles.dealSub}>{empty}</AppText>}
      </View>
      <Switch
        value={!!active}
        disabled={!!busy[key] || (!active && lines.length === 0)}
        onValueChange={v => guard(key, () => setPromoActive(key, v))}
        trackColor={{ false: colors.cardBorder, true: trackOn }}
        thumbColor={active ? thumbOn : colors.textMuted}
        accessibilityLabel={`${title} on or off`}
      />
    </View>
  );

  const body = () => {
    if (isLoading) {
      return (
        <SkeletonScreen label="Loading offers">
          {[0, 1, 2].map(n => (
            <View key={n} style={styles.couponCard}>
              <View style={{ flex: 1 }}>
                <Skeleton width={100} height={14} radius={4} />
                <Skeleton width={150} height={12} radius={4} style={{ marginTop: 8 }} />
                <Skeleton width={120} height={11} radius={4} style={{ marginTop: 8 }} />
              </View>
              <Skeleton width={52} height={32} radius={16} />
            </View>
          ))}
        </SkeletonScreen>
      );
    }
    if (isError) {
      return (
        <View style={styles.stateBox}>
          <AlertCircle color={colors.danger} size={28} />
          <AppText style={styles.stateTitle}>Could not load offers</AppText>
          <AppText style={styles.stateSub}>Please try again. If you are offline, check your connection.</AppText>
          <TouchableOpacity style={styles.retryBtn} onPress={() => reloadSection.promos()} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Try again">
            <AppText style={styles.retryText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      );
    }
    return (
      <>
        {tab === 'offers' ? (
          <>
        {renderPromo({
          key: 'bogo', title: 'Buy One Get One', Icon: Flame, iconColor: colors.danger, iconBg: 'rgba(239, 68, 68, 0.15)',
          active: bogo.isActive, lines: (bogo.offers || []).map(r => bogoLine(r, menuItems || [])), empty: 'No offer set up yet. Create one in the web panel, then switch it on here.',
          trackOn: colors.primaryLight, thumbOn: colors.primary,
        })}
        {renderPromo({
          key: 'freebie', title: 'Free Item on Minimum Cart', Icon: Gift, iconColor: colors.success, iconBg: 'rgba(16, 185, 129, 0.15)',
          active: freebie.isActive, lines: (freebie.tiers || []).map(freebieLine), empty: 'No offer set up yet. Create one in the web panel, then switch it on here.',
          trackOn: colors.successLight, thumbOn: colors.success,
        })}
        <AppText style={styles.note}>These offers are set up in the web panel. Here you can only switch them on or off.</AppText>
          </>
        ) : list.length === 0 ? (
          <View style={styles.stateBox}>
            <Percent color={colors.textMuted} size={28} />
            <AppText style={styles.stateTitle}>No coupons yet</AppText>
            <AppText style={styles.stateSub}>Create a code to bring customers back.</AppText>
          </View>
        ) : list.map(cpn => {
          const st = statusOf(cpn);
          const used = cpn.usageLimit ? `used ${cpn.usageCount} of ${cpn.usageLimit}` : `used ${cpn.usageCount || 0}`;
          return (
            <View key={cpn.id} style={styles.couponCard}>
              <View style={[styles.dealIconBox, { backgroundColor: colors.primaryLight, width: 48, height: 48 }]}>
                <Percent color={colors.primary} size={22} />
              </View>
              <View style={{ flex: 1, paddingHorizontal: 12 }}>
                <View style={styles.codeRow}>
                  <AppText style={styles.couponCode}>{cpn.code}</AppText>
                  <View style={[styles.statusChip, { backgroundColor: st.bg }]}>
                    <AppText style={[styles.statusText, { color: st.color }]}>{st.label}</AppText>
                  </View>
                </View>
                <AppText style={styles.couponDiscount}>{cpn.discount}{cpn.minOrder > 0 ? ` on orders above ₹${cpn.minOrder}` : ' on any order'}</AppText>
                {cpn.outletNames?.length > 1 && <AppText style={styles.couponMeta}>Works in: {cpn.outletNames.join(', ')}</AppText>}
                {cpn.itemIds?.length > 0 && <AppText style={styles.couponMeta}>Only on {cpn.itemIds.length} {cpn.itemIds.length === 1 ? 'dish' : 'dishes'}</AppText>}
                <AppText style={styles.couponMeta}>{used} • {cpn.expired ? 'Expired' : cpn.expiry}</AppText>
              </View>
              <View style={styles.actions}>
                <Switch
                  value={!!cpn.isActive}
                  disabled={!!cpn.expired || !!busy[`tog-${cpn.id}`]}
                  onValueChange={() => guard(`tog-${cpn.id}`, () => toggleCoupon(cpn.id))}
                  trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                  thumbColor={cpn.isActive ? colors.success : colors.textMuted}
                  accessibilityLabel={`Pause or resume ${cpn.code}`}
                />
                <TouchableOpacity
                  style={styles.delBtn}
                  disabled={!!busy[`del-${cpn.id}`]}
                  onPress={() => confirmDelete(cpn)}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete ${cpn.code}`}
                >
                  <Trash2 color={colors.danger} size={18} />
                </TouchableOpacity>
              </View>
            </View>
          );
        })}
      </>
    );
  };

  const firstCode = list.find(c => c.isActive && !c.expired)?.code;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={styles.container}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} tintColor={colors.primary} />}
      >
        <View style={styles.hero}>
          <AppText style={styles.heroTitle}>Boost order volume</AppText>
          <AppText style={styles.heroSub}>Run your own promotions and promo codes</AppText>
          <View style={styles.heroRow}>
            {!!firstCode && <View style={styles.codePill}><AppText style={styles.codePillText}>Use Code {firstCode}</AppText></View>}
          </View>
        </View>
        <View style={styles.segment}>
          {[['offers', 'Offers'], ['coupons', 'My Coupons']].map(([k, label]) => (
            <TouchableOpacity key={k} style={[styles.segBtn, tab === k && styles.segBtnOn]} onPress={() => setTab(k)} activeOpacity={0.85} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
              <AppText style={[styles.segText, tab === k && styles.segTextOn]}>{label}</AppText>
            </TouchableOpacity>
          ))}
        </View>
        {body()}
        <View style={{ height: 40 }} />
      </ScrollView>
      <AddFab onPress={() => setSheetOpen(true)} label="New coupon" />
      <CouponSheet visible={sheetOpen} onClose={() => setSheetOpen(false)} />
    </View>
  );
}

const createStyles = (colors, navy) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  hero: { backgroundColor: navy, borderRadius: radius.lg, padding: 18, marginBottom: 14 },
  heroTitle: { color: '#FFFFFF', fontSize: fs.title, fontWeight: fw.bold },
  heroSub: { color: 'rgba(255,255,255,0.75)', fontSize: fs.secondary, marginTop: 4 },
  heroRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  codePill: { paddingHorizontal: 14, minHeight: 36, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: 'rgba(255,255,255,0.7)' },
  codePillText: { color: '#FFFFFF', fontSize: fs.secondary, fontWeight: fw.semibold },
  segment: { flexDirection: 'row', backgroundColor: colors.surfaceLight, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.cardBorder, padding: 3, marginBottom: 14 },
  segBtn: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  segBtnOn: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.cardBorder },
  segText: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
  segTextOn: { color: colors.text, fontWeight: fw.bold },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    backgroundColor: colors.primary,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    gap: 4,
  },
  addBtnText: {
    color: colors.white,
    fontSize: fs.body,
    fontWeight: fw.semibold,
  },
  sectionHeading: {
    color: colors.textMuted,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
    marginBottom: 10,
    marginTop: 6,
  },
  note: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginBottom: 14,
  },
  specialDealCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 12,
  },
  dealIconBox: {
    width: 40,
    height: 40,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dealTitle: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  dealDesc: {
    color: colors.textSecondary,
    fontSize: fs.label,
    marginTop: 3,
  },
  dealSub: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 3,
  },
  couponCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 10,
  },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  couponCode: {
    color: colors.primary,
    fontSize: fs.body,
    fontWeight: fw.semibold,
    letterSpacing: 0.5,
  },
  statusChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  statusText: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  couponDiscount: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
    marginTop: 4,
  },
  couponMeta: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 3,
  },
  actions: {
    alignItems: 'center',
  },
  delBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateBox: {
    alignItems: 'center',
    paddingVertical: 32,
    paddingHorizontal: 20,
  },
  stateTitle: {
    color: colors.text,
    fontSize: fs.body,
    fontWeight: fw.semibold,
    marginTop: 10,
  },
  stateSub: {
    color: colors.textSecondary,
    fontSize: fs.label,
    marginTop: 4,
    textAlign: 'center',
  },
  retryBtn: {
    minHeight: 44,
    paddingHorizontal: 24,
    marginTop: 14,
    borderRadius: radius.sm,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    color: colors.white,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
});
