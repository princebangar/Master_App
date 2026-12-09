import React, { useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from './AppText';
import OutletLogo from './OutletLogo';
import { ArrowLeft, Bell, ChevronDown, LayoutGrid, Moon, Sun } from 'lucide-react-native';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton } from './Skeleton';
import { useVocab } from '../utils/vertical';
import { mixHex, useHeaderGradient } from '../utils/headerGradient';
import { useAppConfig } from '../context/AppConfigContext';
import OutletSwitcher from './OutletSwitcher';
import { inventoryNav, useInventoryNav } from '../utils/inventoryNav';
import { fs, fw } from '../theme/typography';

const GLASS = 'rgba(255, 255, 255, 0.14)';
const GLASS_BORDER = 'rgba(255, 255, 255, 0.2)';

const reviews = n => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));

function RoundBtn({ onPress, label, children }) {
  return (
    <TouchableOpacity
      style={styles.roundBtn}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {children}
    </TouchableOpacity>
  );
}

/**
 * Top bar on a navy gradient (colours come from the admin's Master settings).
 *   home   : town + bell, then the restaurant card with its cover picture, name, cuisines and rating
 *   others : back arrow, the screen's title, helpdesk and bell
 */
export default function Header({ screen = 'dashboard', flat = false, onOpenNotifications, onBack, onOpenSupport, onOpenProfile }) {
  const { viewAll: viewAllRaw, profile, outlets, unreadNotificationsCount, loadStatus } = useRestaurant();
  const { colors, isDark, toggleTheme } = useTheme();
  const insets = useSafeAreaInsets();
  const gradient = useHeaderGradient();
  const { isQc } = useVocab();
  const invNav = useInventoryNav();
  const openCategory = invNav.category;
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const viewAll = viewAllRaw && !isQc;
  const loading = loadStatus === 'loading';
  const unread = unreadNotificationsCount > 9 ? '9+' : String(unreadNotificationsCount);
  const isHome = screen === 'dashboard';
  const name = viewAll ? 'All outlets' : profile.name;
  const current = (outlets || []).find(o => o.current);
  // "Vijay Nagar" when the owner named the outlet, else the town.
  // A grocery seller has one store, so there is no "main outlet" to name: the town, or nothing.
  const outletLabel = (current && current.outletName) || profile.city || (isQc ? '' : 'Main outlet');

  const titles = {
    inventory: isQc ? 'Products' : 'Inventory',
    orders: 'Orders',
    outlet: isQc ? 'My Store' : 'Our Outlets',
    outletEdit: isQc ? 'Edit Store' : 'Edit Outlet',
    hub: 'Explore',
  };

  const activeGradient = gradient;

  const bell = (
    <RoundBtn
      onPress={onOpenNotifications}
      label={unreadNotificationsCount > 0 ? `Notifications, ${unreadNotificationsCount} unread` : 'Notifications'}
    >
      <Bell color="#FFFFFF" size={19} />
      {unreadNotificationsCount > 0 ? (
        <View style={[styles.badge, { borderColor: activeGradient[0] }]}>
          <AppText style={styles.badgeText}>{unread}</AppText>
        </View>
      ) : null}
    </RoundBtn>
  );

  // Light/dark switch: the one shortcut kept in the top bar.
  const themeBtn = (
    <RoundBtn onPress={toggleTheme} label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}>
      {isDark ? <Sun color="#FFFFFF" size={19} /> : <Moon color="#FFFFFF" size={19} />}
    </RoundBtn>
  );

  return (
    <LinearGradient
      colors={flat ? [activeGradient[0], mixHex(activeGradient[0], activeGradient[1])] : activeGradient}
      start={{ x: 0, y: 0 }}
      end={flat ? { x: 0, y: 1 } : { x: 1, y: 1 }}
      style={[styles.container, { paddingTop: insets.top + 8 }, flat && styles.flat]}
    >
      {/* Soft light swooshes across the bar, behind everything else. */}
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 40" preserveAspectRatio="none" pointerEvents="none">
        <Path d="M0,34 C28,6 58,40 100,2 L100,0 L52,0 C40,18 18,24 0,20 Z" fill="rgba(255,255,255,0.045)" />
        <Path d="M0,38 C30,20 62,42 100,14" stroke="rgba(255,255,255,0.1)" strokeWidth="0.6" fill="none" />
      </Svg>

      {isHome ? (
        <View style={styles.homeRow}>
          <TouchableOpacity
            style={styles.brand}
            onPress={() => setSwitcherOpen(true)}
            disabled={loading || isQc}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`${name}. ${isQc ? '' : 'Switch outlet'}`}
          >
            {viewAll ? (
              <View style={[styles.logo, { backgroundColor: colors.primaryLight }]}><LayoutGrid color={colors.primary} size={20} /></View>
            ) : (
              <OutletLogo logo={profile.logo} name={profile.name} style={styles.logo} background={colors.primary} />
            )}
            <View style={{ flexShrink: 1 }}>
              {loading ? (
                <Skeleton width={130} height={14} radius={5} />
              ) : (
                <AppText style={styles.homeName} numberOfLines={1}>{name}</AppText>
              )}
              {!viewAll && !loading && (
                <View style={styles.statusLine}>
                  {/* a long outlet name is cut short; "Online" never breaks across two lines */}
                  {outletLabel ? <AppText style={[styles.homeSub, { flexShrink: 1 }]} numberOfLines={1}>{outletLabel}</AppText> : null}
                  <View style={[styles.statusDot, { backgroundColor: profile.isOnline ? '#4ADE80' : '#94A3B8' }]} />
                  <AppText style={[styles.homeSub, { flexShrink: 0 }]} numberOfLines={1}>{profile.isOnline ? 'Online' : 'Offline'}</AppText>
                </View>
              )}
            </View>
            {!isQc && <ChevronDown color="rgba(255,255,255,0.85)" size={16} />}
          </TouchableOpacity>
          {themeBtn}
          {bell}
        </View>
      ) : (
        <View style={styles.row}>
          <View style={styles.titleWrap}>
            <RoundBtn
              onPress={() => {
                if (screen === 'inventory') {
                  if (openCategory) { inventoryNav.close(); return; }
                  if (invNav.tab !== 'categories') { inventoryNav.setTab('categories'); return; }
                }
                onBack();
              }}
              label={screen === 'inventory' && (openCategory || invNav.tab !== 'categories') ? 'Back to categories' : 'Back to home'}
            >
              <ArrowLeft color="#FFFFFF" size={20} />
            </RoundBtn>
            <AppText style={styles.title} numberOfLines={1}>
              {screen === 'inventory'
                ? (openCategory ? openCategory.name : invNav.tab === 'addons' ? 'Add-ons' : (isQc ? 'Products' : 'Inventory'))
                : (titles[screen] || name)}
            </AppText>
          </View>
          <View style={styles.actions}>
            {themeBtn}
            {bell}
          </View>
        </View>
      )}

      <OutletSwitcher visible={switcherOpen && !isQc} onClose={() => setSwitcherOpen(false)} />
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    borderBottomLeftRadius: 26,
    borderBottomRightRadius: 26,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 10,
    elevation: 6,
  },
  // A screen that carries on the bar with a HeaderTail draws no rounded bottom or shadow of its own.
  flat: { paddingBottom: 6, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, shadowOpacity: 0, elevation: 0 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  homeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 },
  brand: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  homeName: { color: '#FFFFFF', fontSize: fs.section, fontWeight: fw.semibold, letterSpacing: -0.2 },
  homeSub: { color: 'rgba(255,255,255,0.82)', fontSize: fs.label, fontWeight: fw.semibold, flexShrink: 1 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 1 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  locPill: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, paddingVertical: 6, paddingRight: 8 },
  locText: { color: '#FFFFFF', fontSize: fs.amount, fontWeight: fw.bold, flexShrink: 1 },
  titleWrap: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
  title: { color: '#FFFFFF', fontSize: fs.title, fontWeight: fw.bold, letterSpacing: -0.3, flexShrink: 1 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  roundBtn: {
    width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center',
    backgroundColor: GLASS, borderWidth: 1, borderColor: GLASS_BORDER,
  },
  badge: {
    position: 'absolute', top: -3, right: -3, minWidth: 18, height: 18, borderRadius: 9, borderWidth: 2,
    backgroundColor: '#EF4444', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3,
  },
  badgeText: { color: '#FFFFFF', fontSize: fs.meta, fontWeight: fw.semibold },
  hero: {
    marginTop: 10, minHeight: 120, borderRadius: 20, overflow: 'hidden', justifyContent: 'center',
    padding: 14, backgroundColor: 'rgba(255,255,255,0.08)',
  },
  heroImage: { borderRadius: 20 },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  logo: { width: 56, height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)' },
  logoText: { color: '#FFFFFF', fontSize: fs.title, fontWeight: fw.bold },
  heroName: { color: '#FFFFFF', fontSize: fs.amount, fontWeight: fw.bold, letterSpacing: -0.4 },
  heroSub: { color: 'rgba(255,255,255,0.85)', fontSize: fs.body, fontWeight: fw.semibold, marginTop: 2 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6 },
  ratingText: { color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold },
});
