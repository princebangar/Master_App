import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Image, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import Switch from '../components/MaterialSwitch';
import AppText from '../components/AppText';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { ChefHat, CircleAlert, ClipboardList, Clock, Eye, IndianRupee, MapPin, Pencil, Plus, Store, Trash2 } from 'lucide-react-native';

const HERO = 180;
const WAVE = 28;
const CARD_BG = '#F8FCFA';

import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { imageUri } from '../utils/imageUri';
import { useVocab } from '../utils/vertical';
import { Skeleton } from '../components/Skeleton';
import { useMint } from '../components/InvKit';
import AddOutletSheet from '../components/AddOutletSheet';
import ConfirmSheet from '../components/ConfirmSheet';
import { fs, lh, fw } from '../theme/typography';

const money = n => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const initialsOf = name => String(name || '').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'O';

/** The one badge that says where an outlet stands. Admin approval first, then the owner's own online / offline. */
const stateOf = (o, colors) => {
  if (o.status === 'pending') return { label: 'Pending approval', color: colors.warning, bg: colors.warningLight };
  if (o.status === 'rejected') return { label: 'Not approved', color: colors.danger, bg: colors.dangerLight };
  if (o.isActive === false) return { label: 'Inactive (by admin)', color: colors.danger, bg: colors.dangerLight };
  return o.isAcceptingOrders !== false
    ? { label: 'Online', color: '#10B981', bg: 'rgba(16,185,129,0.15)' }
    : { label: 'Offline', color: colors.danger, bg: colors.dangerLight };
};

/** The online / offline switch (Material). */
function CustomSwitch({ value, onValueChange, disabled }) {
  return <Switch value={value} onValueChange={onValueChange} disabled={disabled} />;
}

/** One of today's numbers on a card: round mint icon badge, value and label. */
function Stat({ label, value, tone, icon: Icon, iconStroke = 2 }) {
  const { colors, isDark } = useTheme();
  const mint = useMint();
  return (
    <View style={styles.stat}>
      <View style={[styles.statIcon, { backgroundColor: mint.soft }]}>
        <Icon color={mint.deep} size={15} strokeWidth={iconStroke} />
      </View>
      <View style={styles.statText}>
        <AppText style={[styles.statValue, isDark && { color: colors.text }, tone && { color: tone }]} numberOfLines={1}>{value}</AppText>
        <AppText style={[styles.statLabel, isDark && { color: colors.textSecondary }]} numberOfLines={1}>{label}</AppText>
      </View>
    </View>
  );
}

/** Outlet card matching the target mock exactly */
export default function OutletsScreen({ onNavigate }) {
  const { colors, isDark } = useTheme();
  const mint = useMint();
  const cardBg = isDark ? colors.cardBg : CARD_BG;
  const dk = {
    card: { ...(isDark ? { backgroundColor: cardBg } : {}), borderColor: mint.line, borderBottomColor: mint.main },
    underline: { backgroundColor: mint.main },
    fab: { backgroundColor: mint.deep, borderColor: mint.line, shadowColor: mint.deep },
    body: isDark && { backgroundColor: cardBg },
    stats: { backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : mint.softer, borderColor: isDark ? colors.border : mint.line },
    statDivider: { backgroundColor: isDark ? colors.border : mint.line },
    chef: { backgroundColor: mint.soft, borderColor: mint.line },
    btnView: { backgroundColor: mint.soft, borderColor: mint.line },
    btnViewText: { color: mint.deep },
    btnEdit: isDark && { backgroundColor: colors.surface, borderColor: colors.border },
    btnEditText: isDark && { color: colors.text },
    btnDelete: isDark && { backgroundColor: mint.redSoft, borderColor: 'rgba(248,113,113,0.4)' },
    btnDeleteText: isDark && { color: mint.red },
  };
  const { outlets, outletsSummary, profile, loadStatus, switchToOutlet, switchingOutlet, setOutletOnline, deleteOutlet, reloadOutlets } = useRestaurant();
  const V = useVocab();
  const qc = V.isQc;
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [removing, setRemoving] = useState(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try { await reloadOutlets(); } catch { /* keep current list */ } finally { setRefreshing(false); }
  }, [reloadOutlets]);

  const open = async o => {
    if (o.current || switchingOutlet) return;
    if (await switchToOutlet(o.id)) onNavigate('dashboard');
  };

  const view = o => (o.current ? onNavigate('dashboard') : open(o));

  const [ask, setAsk] = useState(null);
  const confirmRemove = o => setAsk({ o, kind: o.current ? 'open' : 'remove' });
  const doRemove = async () => {
    const o = ask?.o;
    setAsk(null);
    if (!o) return;
    setRemoving(o.id);
    try { await deleteOutlet(o.id); } finally { setRemoving(null); }
  };
  const askLive = ask?.o?.status === 'approved';

  const loading = loadStatus === 'loading' && !outlets.length;
  const rows0 = outlets.length
    ? outlets
    : profile.id
      ? [{ id: profile.id, name: profile.name, status: profile.status || 'approved', isAcceptingOrders: profile.isOnline, image: profile.logo, current: true, canSwitch: true }]
      : [];
  const rows = qc ? rows0.slice(0, 1) : rows0;

  const todayBy = useMemo(() => new Map((outletsSummary?.outlets || []).map(x => [String(x.id), x])), [outletsSummary]);
  const pendingCount = rows.filter(o => o.status === 'pending').length;

  return (
    <View style={[styles.screen, isDark && { backgroundColor: colors.bg }]}>
      {/* Decorative flowing organic curve on background */}
      <Svg style={StyleSheet.absoluteFill} pointerEvents="none" preserveAspectRatio="none" viewBox="0 0 100 100">
        <Path d="M0,82 C30,78 55,90 75,78 C88,72 95,66 100,60 L100,100 L0,100 Z" fill={mint.softer} />
        <Path d="M0,86 C35,82 60,92 80,80 C92,73 97,68 100,62" stroke={mint.line} strokeWidth="0.8" fill="none" />
        <Path d="M0,22 C30,30 70,14 100,26" stroke={mint.softer} strokeWidth="0.8" fill="none" />
      </Svg>

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
      >
        {!loading && pendingCount > 0 && (
          <View style={[styles.notice, isDark && { backgroundColor: colors.warningLight }]}>
            <Clock color={colors.warning} size={16} />
            <AppText style={[styles.noticeText, isDark && { color: colors.warning }]}>
              {pendingCount} {pendingCount === 1 ? 'outlet is' : 'outlets are'} waiting for the admin. {pendingCount === 1 ? 'It' : 'They'} can take orders once approved.
            </AppText>
          </View>
        )}

        {loading
          ? (qc ? [0] : [0, 1]).map(i => (
              <View key={i} style={[styles.card, dk.card]}>
                <Skeleton height={HERO} radius={0} />
                <View style={{ padding: 16, gap: 12 }}>
                  <Skeleton width="100%" height={68} radius={24} />
                  <Skeleton width="100%" height={60} radius={24} />
                  <Skeleton width="100%" height={48} radius={24} />
                </View>
              </View>
            ))
          : rows.map(o => {
              const st = stateOf(o, colors);
              const approved = o.status === 'approved';
              const where = [o.area, o.city].filter(Boolean).join(', ');
              const busy = removing === o.id;
              const today = approved ? todayBy.get(String(o.id)) : null;
              const inactive = o.isActive === false;
              const online = o.isAcceptingOrders !== false && !inactive;

              return (
                <View key={o.id} style={[styles.card, dk.card]}>
                  {/* HERO PHOTO SECTION */}
                  <View style={styles.hero}>
                    {o.image ? (
                      <Image source={{ uri: imageUri(o.image) }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors />
                    ) : (
                      <LinearGradient colors={[colors.primary, colors.primaryDark]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[StyleSheet.absoluteFill, styles.noPhoto]}>
                        <AppText style={styles.initials}>{initialsOf(o.name)}</AppText>
                      </LinearGradient>
                    )}

                    {/* Gradient Overlay for high text legibility */}
                    <LinearGradient
                      colors={['rgba(0,0,0,0.48)', 'rgba(0,0,0,0.05)', 'rgba(4,28,18,0.5)', 'rgba(4,28,18,0.92)']}
                      locations={[0, 0.28, 0.62, 1]}
                      style={StyleSheet.absoluteFill}
                      pointerEvents="none"
                    />

                    {/* Top Badges */}
                    <View style={styles.heroTop}>
                      <View style={styles.badge}>
                        <View style={[styles.dot, { backgroundColor: st.color }]} />
                        <AppText style={styles.badgeText}>{st.label}</AppText>
                      </View>
                      {approved && online && (
                        <View style={styles.currentTag}>
                          <Clock color={mint.main} size={14} strokeWidth={2.4} />
                          <AppText style={styles.currentTagText}>Open now</AppText>
                        </View>
                      )}
                    </View>

                    {/* Bottom Info on Photo */}
                    <View style={styles.heroBottom}>
                      <AppText style={styles.name} numberOfLines={2}>{o.name}</AppText>
                      {!!o.outletCode && <AppText style={styles.code}>{o.outletCode}</AppText>}
                      {!!where && (
                        <View style={styles.whereRow}>
                          <MapPin color="#FFFFFF" size={12} />
                          <AppText style={styles.where} numberOfLines={1}>{where}</AppText>
                        </View>
                      )}
                      <View style={[styles.underline, dk.underline]} />
                    </View>

                    {/* The smooth S-curve wave cutting over the photo */}
                    <Svg style={styles.wave} width="100%" height={WAVE} viewBox={`0 0 100 ${WAVE}`} preserveAspectRatio="none" pointerEvents="none">
                      <Path d={`M0,${WAVE - 6} C32,${WAVE - 6} 58,${WAVE - 16} 80,${WAVE - 30} C88,${WAVE - 36} 94,${WAVE - 40} 100,2 L100,${WAVE} L0,${WAVE} Z`} fill={cardBg} />
                    </Svg>
                  </View>

                  {/* CARD BODY */}
                  <View style={[styles.body, dk.body]}>
                    {/* STATS ROW */}
                    <View style={[styles.stats, dk.stats]}>
                      <Stat
                        icon={ClipboardList}
                        value={today ? String(today.ordersToday || 0) : '-'}
                        label="Orders"
                      />
                      <View style={[styles.statDivider, dk.statDivider]} />
                      <Stat
                        icon={IndianRupee}
                        value={today ? money(today.revenueToday) : '-'}
                        label="Revenue"
                        iconStroke={2.5}
                      />
                      <View style={[styles.statDivider, dk.statDivider]} />
                      <Stat
                        icon={Clock}
                        value={today ? String(today.waiting || 0) : '-'}
                        label="Waiting"
                        tone={(today?.waiting ?? 0) > 0 ? colors.warning : undefined}
                      />
                    </View>

                    {/* Status banners if pending or rejected */}
                    {o.status === 'pending' && (
                      <View style={[styles.banner, { backgroundColor: colors.warningLight }]}>
                        <Clock color={colors.warning} size={16} />
                        <AppText style={[styles.bannerText, { color: colors.warning }]}>Waiting for admin approval. You can edit the details meanwhile.</AppText>
                      </View>
                    )}
                    {o.status === 'rejected' && (
                      <View style={[styles.banner, { backgroundColor: colors.dangerLight }]}>
                        <CircleAlert color={colors.danger} size={16} />
                        <AppText style={[styles.bannerText, { color: colors.danger }]}>{o.rejectionReason ? `Not approved: ${o.rejectionReason}` : 'Not approved by the admin. Edit the details and send again.'}</AppText>
                      </View>
                    )}
                    {o.reviewStatus === 'pending' && (
                      <View style={[styles.banner, { backgroundColor: colors.warningLight }]}>
                        <Clock color={colors.warning} size={16} />
                        <AppText style={[styles.bannerText, { color: colors.warning }]}>{`Changes in review. This ${V.outlet} keeps running on its current details until the admin approves them.`}</AppText>
                      </View>
                    )}
                    {o.reviewStatus === 'rejected' && (
                      <View style={[styles.banner, { backgroundColor: colors.dangerLight }]}>
                        <CircleAlert color={colors.danger} size={16} />
                        <AppText style={[styles.bannerText, { color: colors.danger }]}>{o.reviewRejectionReason ? `Changes not approved: ${o.reviewRejectionReason}` : 'Your changes were not approved.'}</AppText>
                      </View>
                    )}

                    {/* TAKING ORDERS STATUS CONTAINER */}
                    {approved && (
                      <View style={[styles.toggleRow, { backgroundColor: online ? mint.soft : (isDark ? colors.surfaceLight : '#F1F5F9'), borderColor: online ? mint.line : (isDark ? colors.border : '#E2E8F0') }]}>
                        <View style={[styles.toggleDot, { backgroundColor: online ? mint.main : (isDark ? colors.textMuted : '#94A3B8') }]} />
                        <View style={{ flex: 1 }}>
                          <View style={styles.toggleTitleRow}>
                            <AppText style={[styles.toggleTitle, { color: online ? mint.deep : '#334155' }, isDark && { color: colors.text }]}>
                              {online ? 'Taking orders' : 'Not taking orders'}
                            </AppText>
                            {online && (
                              <Svg width={14} height={12} viewBox="0 0 14 12" style={{ marginLeft: 6 }}>
                                <Path d="M2,9 L5,3 M7,11 L11,1" stroke={mint.main} strokeWidth="2" strokeLinecap="round" />
                              </Svg>
                            )}
                          </View>
                          <AppText style={[styles.toggleSub, { color: online ? '#4B6B5B' : '#64748B' }, isDark && { color: colors.textSecondary }]}>
                            {inactive
                              ? 'Made inactive by the admin. Contact support to open it.'
                              : online
                              ? 'Customers can order now'
                              : 'Switch on to get orders'}
                          </AppText>
                        </View>
                        <CustomSwitch
                          value={online}
                          disabled={inactive}
                          onValueChange={v => setOutletOnline(o.id, v)}
                        />
                      </View>
                    )}

                    {/* ACTION BUTTONS ROW */}
                    <View style={styles.actions}>
                      {approved && (
                        <TouchableOpacity
                          style={[styles.btn, styles.btnView, dk.btnView]}
                          onPress={() => view(o)}
                          disabled={switchingOutlet}
                          activeOpacity={0.85}
                          accessibilityRole="button"
                          accessibilityLabel={`View ${o.name}`}
                        >
                          <Eye color={mint.deep} size={15} strokeWidth={2.2} />
                          <AppText style={[styles.btnViewText, dk.btnViewText]}>View</AppText>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        style={[styles.btn, styles.btnEdit, dk.btnEdit]}
                        onPress={() => onNavigate('outletEdit', o.id)}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        accessibilityLabel={`Edit ${o.name}`}
                      >
                        <Pencil color={isDark ? colors.text : '#111827'} size={14} strokeWidth={2.2} />
                        <AppText style={[styles.btnEditText, dk.btnEditText]}>Edit</AppText>
                      </TouchableOpacity>
                      {!qc && (
                        <TouchableOpacity
                          style={[styles.btn, styles.btnDelete, dk.btnDelete]}
                          onPress={() => confirmRemove(o)}
                          disabled={busy}
                          activeOpacity={0.85}
                          accessibilityRole="button"
                          accessibilityLabel={`${approved ? 'Remove' : 'Withdraw'} ${o.name}`}
                        >
                          {busy ? (
                            <ActivityIndicator color={isDark ? mint.red : '#DC2626'} size="small" />
                          ) : (
                            <Trash2 color={isDark ? mint.red : '#DC2626'} size={14} strokeWidth={2.2} />
                          )}
                          <AppText style={[styles.btnDeleteText, dk.btnDeleteText]}>Delete</AppText>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>

                  {/* FLOATING CHEF HAT BADGE */}
                  <View style={[styles.chef, dk.chef]} pointerEvents="none">
                    <ChefHat color={mint.main} size={18} strokeWidth={2} />
                  </View>
                </View>
              );
            })}

        {!loading && !rows.length && (
          <View style={styles.empty}>
            <View style={[styles.emptyIcon, isDark && { backgroundColor: mint.soft }]}><Store color={colors.primary} size={30} /></View>
            <AppText style={[styles.emptyTitle, isDark && { color: colors.text }]}>No outlets yet</AppText>
            <AppText style={[styles.emptySub, isDark && { color: colors.textSecondary }]}>Add your first outlet to start taking orders.</AppText>
          </View>
        )}
      </ScrollView>

      {/* Floating Action Button (FAB) */}
      {!qc && !loading && (
        <TouchableOpacity
          style={[styles.fab, dk.fab]}
          onPress={() => setAdding(true)}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Add a new outlet"
        >
          <Plus color="#FFFFFF" size={22} strokeWidth={2.8} />
        </TouchableOpacity>
      )}

      {!qc && <AddOutletSheet visible={adding} onClose={() => setAdding(false)} />}

      <ConfirmSheet
        visible={!!ask}
        danger={ask?.kind === 'remove'}
        title={ask?.kind === 'open' ? `This ${V.outlet} is open now` : askLive ? `Remove this ${V.outlet}?` : `Withdraw this ${V.outlet}?`}
        message={ask?.kind === 'open'
          ? `Open another ${V.outlet} first, then you can remove ${ask?.o?.name}.`
          : `${ask?.o?.name} will be taken off your account. Its past orders stay in your records.`}
        confirmLabel={askLive ? 'Remove' : 'Withdraw'}
        cancelLabel="Keep it"
        onConfirm={ask?.kind === 'remove' ? doRemove : undefined}
        onClose={() => setAsk(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F6FAF8',
  },
  content: {
    padding: 16,
    paddingTop: 16,
    paddingBottom: 110,
    gap: 16,
  },

  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF3C7',
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  noticeText: {
    flex: 1,
    color: '#D97706',
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
    lineHeight: lh.secondary,
  },

  card: {
    backgroundColor: CARD_BG,
    borderRadius: 24,
    borderWidth: 1.5,
    borderColor: 'rgba(18, 128, 90, 0.45)',
    borderBottomWidth: 2.5,
    borderBottomColor: '#12805A',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },

  hero: {
    height: HERO,
    backgroundColor: '#1E2330',
    justifyContent: 'space-between',
  },
  noPhoto: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: {
    color: 'rgba(255,255,255,0.28)',
    fontSize: 72,
    fontWeight: fw.bold,
    letterSpacing: 2,
    marginBottom: 24,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
  },
  heroBottom: {
    paddingHorizontal: 14,
    paddingBottom: WAVE + 2,
    gap: 2,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(6, 26, 16, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: fs.label,
    fontWeight: fw.semibold,
    letterSpacing: 0.3,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  currentTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(6, 26, 16, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
  },
  currentTagText: {
    color: '#FFFFFF',
    fontSize: fs.label,
    fontWeight: fw.semibold,
    letterSpacing: 0.3,
  },
  name: {
    color: '#FFFFFF',
    fontSize: fs.amount,
    fontWeight: fw.bold,
    letterSpacing: 0.1,
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 8,
    textShadowOffset: { width: 0, height: 1 },
  },
  code: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: fs.label,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
  },
  whereRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 1,
  },
  where: {
    color: '#FFFFFF',
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
    flexShrink: 1,
  },
  underline: {
    width: 34,
    height: 3,
    borderRadius: 2,
    backgroundColor: '#34D399',
    marginTop: 3,
  },

  wave: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: -1,
    height: WAVE,
  },
  chef: {
    position: 'absolute',
    right: 14,
    top: HERO - 30,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E3F5EC',
    borderWidth: 1.5,
    borderColor: '#BFE6D2',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0B5D3B',
    shadowOpacity: 0.22,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 5,
  },

  body: {
    backgroundColor: CARD_BG,
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 12,
    gap: 8,
  },

  stats: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F3F9F5',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#DFEDE4',
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  stat: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  statIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#DCF3E7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  statText: {
    flexShrink: 1,
  },
  statValue: {
    color: '#111827',
    fontSize: fs.cardTitle,
    fontWeight: fw.semibold,
    letterSpacing: -0.3,
  },
  statLabel: {
    color: '#6B7280',
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 1,
  },
  statDivider: {
    width: 1,
    height: 26,
    backgroundColor: '#DFEDE4',
  },

  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  bannerText: {
    flex: 1,
    fontSize: fs.secondary,
    lineHeight: lh.secondary,
    fontWeight: fw.semibold,
  },

  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  toggleDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
  toggleTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  toggleTitle: {
    fontSize: fs.body,
    fontWeight: fw.semibold,
    letterSpacing: -0.2,
  },
  toggleSub: {
    fontSize: fs.meta,
    fontWeight: fw.medium,
    marginTop: 1,
  },
  switchTrack: {
    width: 42,
    height: 24,
    borderRadius: 12,
    padding: 3,
    justifyContent: 'center',
  },
  switchTrackOn: {
    backgroundColor: '#00A859',
    shadowColor: '#00A859',
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  switchTrackOff: {
    backgroundColor: '#CBD5E1',
  },
  switchThumb: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  switchThumbOn: {
    alignSelf: 'flex-end',
  },
  switchThumbOff: {
    alignSelf: 'flex-start',
  },

  actions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 0,
  },
  btn: {
    flex: 1,
    height: 38,
    borderRadius: 19,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  btnView: {
    backgroundColor: '#E2F4EC',
    borderWidth: 1,
    borderColor: '#BFE6D2',
  },
  btnViewText: {
    color: '#0B5D3B',
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  btnEdit: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
  },
  btnEditText: {
    color: '#111827',
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  btnDelete: {
    backgroundColor: '#FDECEC',
    borderWidth: 1.5,
    borderColor: '#FCA5A5',
  },
  btnDeleteText: {
    color: '#DC2626',
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },

  empty: {
    alignItems: 'center',
    paddingVertical: 40,
    gap: 8,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#E2F4EC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    color: '#111827',
    fontSize: fs.section,
    fontWeight: fw.semibold,
    marginTop: 6,
  },
  emptySub: {
    color: '#64748B',
    fontSize: fs.body,
  },

  fab: {
    position: 'absolute',
    right: 20,
    bottom: 24,
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#042818',
    borderWidth: 1.5,
    borderColor: 'rgba(18, 128, 90, 0.6)',
    elevation: 8,
    shadowColor: '#0B5D3B',
    shadowOpacity: 0.55,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
  },
});
