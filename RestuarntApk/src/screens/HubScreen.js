import React, { useState } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator } from 'react-native';
import { Alert } from '../components/AppAlert';
import Switch from '../components/MaterialSwitch';
import AppText, { AppTextInput } from '../components/AppText';
import {
  FileSpreadsheet,
  Clock,
  MapPin,
  Tag,
  Star,
  ShieldAlert,
  Undo2,
  FileText,
  Headphones,
  Settings,
  BarChart3,
  TrendingUp,
  Boxes,
  Palette,
  Sun,
  Moon,
  ChevronRight,
  UtensilsCrossed,
  Volume2,
  Wallet,
  Store,
  Gift,
  PackagePlus,
  Percent,
  LogOut,
  Trash2,
} from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { useVocab } from '../utils/vertical';
import { Skeleton } from '../components/Skeleton';
import { useAuth } from '../context/AuthContext';
import { deleteAccountApi } from '../api/restaurant';
import { fs, fw } from '../theme/typography';

export default function HubScreen({ onNavigate }) {
  const {
    profile,
    isSoundAlertEnabled,
    setIsSoundAlertEnabled,
    unreadNotificationsCount,
    outlet,
    loadStatus,
  } = useRestaurant();

  const {
    isDark,
    setThemeMode,
    colors,
    modePref,
  } = useTheme();
  const V = useVocab();
  const qc = V.isQc;
  const { signOut } = useAuth();
  const [deleting, setDeleting] = useState(false);

  const confirmLogout = () =>
    Alert.alert('Log out', `Log out of this ${qc ? 'store' : 'restaurant'} account on this phone?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Log out', style: 'destructive', onPress: signOut },
    ]);

  // Two confirmations; the server refuses while orders are open or money is owed, and its message is shown as is.
  const confirmDelete = () => {
    if (deleting) return;
    Alert.alert(
      'Delete account?',
      `Your ${qc ? 'store' : 'restaurant'} will be closed and removed from the app for customers. This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Continue',
          style: 'destructive',
          onPress: () =>
            Alert.alert('Delete permanently?', 'Last check: you will be logged out and cannot sign in to this account again.', [
              { text: 'Keep account', style: 'cancel' },
              {
                text: 'Delete forever',
                style: 'destructive',
                onPress: async () => {
                  setDeleting(true);
                  try {
                    await deleteAccountApi();
                    await signOut();
                  } catch (e) {
                    Alert.alert('Could not delete the account.', e?.message || 'Please try again.');
                    setDeleting(false);
                  }
                },
              },
            ]),
        },
      ],
    );
  };

  // Subtitles that come from the server: a grey line until it has answered, a plain generic line if a value is missing.
  const profileLoading = loadStatus === 'loading';
  const outletLoading = profileLoading || !outlet.loaded;
  const od = outlet.data;
  const open = clock12(od?.openingTime);
  const close = clock12(od?.closingTime);
  const days = od?.openDays?.length || 0;
  const hoursSub = open && close
    ? `${open} – ${close}${days ? ` • ${days === 7 ? '7 days open' : `${days} days open`}` : ''}`
    : 'Opening hours & open days';
  const zoneSub = Number(od?.deliveryRadiusKm) > 0 ? `Delivery radius ${Number(od.deliveryRadiusKm)} km` : 'Delivery area, radius & fulfilment';

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      {/* 1. APPEARANCE: light / dark only. Branding is controlled by the admin. */}
      <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
        <View style={styles.cardHeader}>
          <View style={[styles.iconBox, { backgroundColor: colors.primaryLight }]}>
            <Palette color={colors.primary} size={18} />
          </View>
          <View style={{ flex: 1, marginLeft: 10 }}>
            <AppText style={[styles.cardTitle, { color: colors.text }]}>Appearance</AppText>
            <AppText style={[styles.cardSub, { color: colors.textSecondary }]}>
              Choose light or dark mode. Branding colours are set by the platform.
            </AppText>
          </View>
        </View>

        {/* Light vs Dark Switcher Buttons */}
        <View style={[styles.themeModeRow, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <TouchableOpacity
            style={[
              styles.themeOptionBtn,
              !isDark && [styles.themeOptionActive, { backgroundColor: colors.cardBg, borderColor: colors.primary }],
            ]}
            onPress={() => setThemeMode('light')}
            activeOpacity={0.7}
          >
            <Sun color={!isDark ? colors.primary : colors.textMuted} size={16} />
            <AppText
              style={[
                styles.themeOptionText,
                { color: !isDark ? colors.primary : colors.textSecondary },
                !isDark && { fontWeight: fw.bold },
              ]}
            >
              Light mode
            </AppText>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.themeOptionBtn,
              isDark && [styles.themeOptionActive, { backgroundColor: colors.cardBg, borderColor: colors.primary }],
            ]}
            onPress={() => setThemeMode('dark')}
            activeOpacity={0.7}
          >
            <Moon color={isDark ? colors.primary : colors.textMuted} size={16} />
            <AppText
              style={[
                styles.themeOptionText,
                { color: isDark ? colors.primary : colors.textSecondary },
                isDark && { fontWeight: fw.bold },
              ]}
            >
              Dark mode
            </AppText>
          </TouchableOpacity>
        </View>
        <TouchableOpacity
          style={[styles.systemBtn, { borderColor: modePref === 'system' ? colors.primary : colors.border }]}
          onPress={() => setThemeMode('system')}
          activeOpacity={0.7}
        >
          <AppText style={{ color: modePref === 'system' ? colors.primary : colors.textSecondary, fontWeight: fw.semibold, fontSize: fs.meta }}>
            {modePref === 'system' ? '✓ ' : ''}Follow phone setting (Auto)
          </AppText>
        </TouchableOpacity>

      </View>

      {/* 2. STORE OPERATIONS & MENUS */}
      <AppText style={[styles.groupHeading, { color: colors.textMuted }]}>Store Operations</AppText>
      <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
        <HubMenuItem
          icon={Store}
          title={qc ? 'My store' : 'My outlets'}
          sub={qc ? 'Edit your store, online or offline' : 'Add, edit, remove, online or offline'}
          onPress={() => onNavigate('outlets')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={Store}
          title={qc ? 'Store details' : 'Outlet details'}
          sub={outlet.complete ? (qc ? 'Address, timings & delivery' : 'Address, timings, cuisines & delivery') : 'Setup needed: customers cannot see you yet'}
          loading={outletLoading}
          onPress={() => onNavigate('outletEdit', profile.id)}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={FileText}
          title="Documents"
          sub={profile.documentReview?.status === 'rejected' ? 'Not approved: fix and send again' : profile.documentReview?.status === 'pending' ? 'Under review by the admin' : 'PAN, GST & FSSAI licence'}
          onPress={() => onNavigate('documents')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={Clock}
          title={qc ? 'Store Operating Hours' : 'Outlet Operating Hours'}
          sub={hoursSub}
          loading={outletLoading}
          onPress={() => onNavigate('timings')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={MapPin}
          title="Delivery Zones & Radius"
          sub={zoneSub}
          loading={outletLoading}
          onPress={() => onNavigate('zones')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={Boxes}
          title={qc ? 'Stock & Products' : 'Item Inventory & Stock (86)'}
          sub={qc ? 'Mark products in/out of stock instantly' : 'Mark items in/out of stock instantly'}
          onPress={() => onNavigate('inventory')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={UtensilsCrossed}
          title={qc ? 'Products & Categories' : 'Full Menu & Categories'}
          sub={qc ? 'Edit prices, units & add products' : 'Edit prices, descriptions & add dishes'}
          onPress={() => onNavigate('menus')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={FileSpreadsheet}
          title={qc ? 'Upload Products from a Sheet' : 'Upload Menu from a Sheet'}
          sub={qc ? 'Add or update many products with Excel / CSV' : 'Add or update many dishes with Excel / CSV'}
          onPress={() => onNavigate('bulkUpload')}
          colors={colors}
        />
        {!qc && (
          <>
            <View style={[styles.divider, { backgroundColor: colors.border }]} />
            <HubMenuItem
              icon={PackagePlus}
              title="Combos"
              sub="Sell several dishes together at one price"
              onPress={() => onNavigate('combos')}
              colors={colors}
            />
          </>
        )}
      </View>

      {/* 3. MARKETING & BUSINESS GROWTH */}
      <AppText style={[styles.groupHeading, { color: colors.textMuted }]}>Promotions & Insights</AppText>
      <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
        <HubMenuItem
          icon={Tag}
          title="Offers & Promo Coupons"
          sub="Flat discounts, free delivery & festive deals"
          onPress={() => onNavigate('offers')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={BarChart3}
          title="Performance Analytics"
          sub={qc ? 'Top selling products, conversion & sales spikes' : "Top selling items, conversion & sales spikes"}
          onPress={() => onNavigate('analytics')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={TrendingUp}
          title="Daily Business Reports"
          sub={qc ? 'Daily settlements & product sales breakdowns' : 'Daily settlements & item sales breakdowns'}
          onPress={() => onNavigate('reports')}
          colors={colors}
        />
      </View>

      {/* 4. CUSTOMER REVIEWS & CLAIMS */}
      <AppText style={[styles.groupHeading, { color: colors.textMuted }]}>Customer Experience</AppText>
      <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
        <HubMenuItem
          icon={Star}
          title="Ratings & Reviews"
          sub={profile.totalReviews > 0 ? `★ ${profile.rating} (${profile.totalReviews} verified reviews)` : 'Reply to customer feedback & track your rating'}
          loading={profileLoading}
          onPress={() => onNavigate('reviews')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        {qc && (
          <>
            <HubMenuItem
              icon={Undo2}
              title="Returns"
              sub="Approve return requests and confirm items that came back"
              onPress={() => onNavigate('returns')}
              colors={colors}
            />
            <View style={[styles.divider, { backgroundColor: colors.border }]} />
          </>
        )}
        <HubMenuItem
          icon={ShieldAlert}
          title="Customer Complaints & Claims"
          sub={qc ? 'Damaged, wrong or missing products & refund disputes' : 'Spills, wrong items & quality refund disputes'}
          onPress={() => onNavigate('complaints')}
          colors={colors}
        />
      </View>

      {/* 5. FINANCES & TAXES */}
      <AppText style={[styles.groupHeading, { color: colors.textMuted }]}>Payouts & Invoices</AppText>
      <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
        <HubMenuItem
          icon={Wallet}
          title="Earnings & Wallet"
          sub="Balance, withdrawals & payout history"
          onPress={() => onNavigate('earnings')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={Percent}
          title="Commission & payouts"
          sub="What the platform charges, delivery and settlement rules"
          onPress={() => onNavigate('rules')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={Gift}
          title="Refer & Earn"
          sub={qc ? 'Invite another store and earn a reward' : 'Invite another restaurant and earn a reward'}
          onPress={() => onNavigate('referral')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={FileText}
          title="GST Invoices & Statements"
          sub="Monthly sales, commission & earnings"
          onPress={() => onNavigate('invoices')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={FileText}
          title="Terms & Policies"
          sub="Terms, privacy, refund and cancellation policies"
          onPress={() => onNavigate('cms')}
          colors={colors}
        />
      </View>

      {/* 6. TERMINAL SETTINGS & HELPDESK */}
      <AppText style={[styles.groupHeading, { color: colors.textMuted }]}>Terminal & Support</AppText>
      <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
        {/* Sound toggle quick row */}
        <View style={styles.menuRow}>
          <View style={[styles.itemIconBox, { backgroundColor: colors.surface }]}>
            <Volume2 color={colors.primary} size={18} />
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <AppText style={[styles.itemTitle, { color: colors.text }]}>Order Chime Audio</AppText>
            <AppText style={[styles.itemSub, { color: colors.textSecondary }]}>
              Loud bell alerts when a new order arrives.
            </AppText>
          </View>
          <Switch
            value={isSoundAlertEnabled}
            onValueChange={setIsSoundAlertEnabled}
            trackColor={{ false: '#64748B', true: colors.primaryLight }}
            thumbColor={isSoundAlertEnabled ? colors.primary : '#CBD5E1'}
          />
        </View>

        <View style={[styles.divider, { backgroundColor: colors.border }]} />

        <HubMenuItem
          icon={Settings}
          title="Alert & App Settings"
          sub="Order alert sound and app details"
          onPress={() => onNavigate('settings')}
          colors={colors}
        />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <HubMenuItem
          icon={Headphones}
          title="Partner Support & Helpdesk"
          sub="Raise a ticket and read the replies"
          onPress={() => onNavigate('support')}
          colors={colors}
        />
      </View>

      {/* 7. SESSION: always the last thing on the screen */}
      <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
        <TouchableOpacity style={styles.menuRow} onPress={confirmLogout} activeOpacity={0.7}>
          <View style={[styles.itemIconBox, { backgroundColor: colors.surface }]}>
            <LogOut color={colors.danger} size={18} />
          </View>
          <AppText style={[styles.itemTitle, { color: colors.danger, flex: 1, marginLeft: 12 }]}>Log out</AppText>
        </TouchableOpacity>
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <TouchableOpacity style={styles.menuRow} onPress={confirmDelete} disabled={deleting} activeOpacity={0.7}>
          <View style={[styles.itemIconBox, { backgroundColor: colors.surface }]}>
            {deleting ? <ActivityIndicator color={colors.danger} size="small" /> : <Trash2 color={colors.danger} size={18} />}
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <AppText style={[styles.itemTitle, { color: colors.danger }]}>Delete account</AppText>
            <AppText style={[styles.itemSub, { color: colors.textSecondary }]}>Close this account permanently</AppText>
          </View>
        </TouchableOpacity>
      </View>

      <View style={{ height: 30 }} />
    </ScrollView>
  );
}

/** "14:30" -> "2:30 PM"; anything that is not HH:MM comes back empty. */
const clock12 = v => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || ''));
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
};

function HubMenuItem({ icon: Icon, title, sub, onPress, colors, loading }) {
  return (
    <TouchableOpacity style={styles.menuRow} onPress={onPress} activeOpacity={0.7}>
      <View style={[styles.itemIconBox, { backgroundColor: colors.surface }]}>
        <Icon color={colors.primary} size={18} />
      </View>
      <View style={{ flex: 1, marginLeft: 12 }}>
        <AppText style={[styles.itemTitle, { color: colors.text }]}>{title}</AppText>
        {loading ? (
          <Skeleton width="60%" height={10} radius={4} style={{ marginTop: 3 }} />
        ) : (
          !!sub && <AppText style={[styles.itemSub, { color: colors.textSecondary }]}>{sub}</AppText>
        )}
      </View>
      <ChevronRight color={colors.textMuted} size={18} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  systemBtn: { marginTop: 8, borderWidth: 1, borderRadius: 10, paddingVertical: 9, alignItems: 'center' },
  hexRow: { flexDirection: 'row', alignItems: 'center', marginTop: 12, gap: 8 },
  hexPreview: { width: 36, height: 36, borderRadius: 10 },
  headerSwatch: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  headerSwatchText: { color: '#FFFFFF', fontSize: fs.meta, fontWeight: fw.semibold },
  hexInput: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, height: 40, fontWeight: fw.semibold },
  hexApply: { paddingHorizontal: 16, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
    paddingBottom: 40,
  },
  card: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: 14,
    marginBottom: 16,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  cardSub: {
    fontSize: fs.meta,
    marginTop: 1,
  },
  themeModeRow: {
    flexDirection: 'row',
    borderRadius: radius.md,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  themeOptionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'transparent',
    gap: 6,
  },
  themeOptionActive: {},
  themeOptionText: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  colorPaletteSection: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: 'rgba(148, 163, 184, 0.15)',
  },
  sectionLabel: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginBottom: 8,
  },
  colorSwatchesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  colorSwatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  colorSwatchActive: {
    borderWidth: 2.5,
    transform: [{ scale: 1.1 }],
  },
  activeAccentName: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 6,
  },
  groupHeading: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
    marginBottom: 8,
    marginLeft: 4,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  itemIconBox: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemTitle: {
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  itemSub: {
    fontSize: fs.label,
    marginTop: 2,
  },
  divider: {
    height: 1,
    marginVertical: 4,
  },
});

