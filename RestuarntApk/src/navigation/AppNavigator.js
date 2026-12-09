import useKeyboardHeight from '../utils/useKeyboardHeight';
import { onPushOpened } from '../utils/push';
import { useOnline } from '../utils/network';
import OfflineBanner from '../components/OfflineBanner';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { View, StyleSheet, TouchableOpacity, StatusBar, BackHandler } from 'react-native';
import AppText from '../components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import Header from '../components/Header';
import OrderAlertOverlay from '../components/OrderAlertOverlay';
import { OverlayPrompt } from '../components/OverlayPermission';
import { inventoryNav } from '../utils/inventoryNav';
import TabBar from '../components/TabBar';

// Screens
import DashboardScreen from '../screens/DashboardScreen';
import OrdersScreen from '../screens/OrdersScreen';
import MenusScreen from '../screens/MenusScreen';
import InventoryScreen from '../screens/InventoryScreen';
import EarningsWalletScreen from '../screens/EarningsWalletScreen';
import OffersCouponsScreen from '../screens/OffersCouponsScreen';
import ZoneSetupScreen from '../screens/ZoneSetupScreen';
import ReviewsScreen from '../screens/ReviewsScreen';
import SupportScreen from '../screens/SupportScreen';
import FeedbackScreen from '../screens/FeedbackScreen';
import ComplaintsScreen from '../screens/ComplaintsScreen';
import ReturnsScreen from '../screens/ReturnsScreen';
import InvoicesTaxScreen from '../screens/InvoicesTaxScreen';
import BulkUploadScreen from '../screens/BulkUploadScreen';
import CMSPagesScreen from '../screens/CMSPagesScreen';
import RestaurantInfoScreen from '../screens/RestaurantInfoScreen';
import SettingsScreen from '../screens/SettingsScreen';
import ReportsScreen from '../screens/ReportsScreen';
import AnalyticsScreen from '../screens/AnalyticsScreen';
import NotificationsScreen from '../screens/NotificationsScreen';
import StorefrontScreen from '../screens/StorefrontScreen';
import OutletSetupScreen from '../screens/OutletSetupScreen';
import OutletsScreen from '../screens/OutletsScreen';
import ReferralScreen from '../screens/ReferralScreen';
import RulesScreen from '../screens/RulesScreen';
import { useVocab } from '../utils/vertical';
import CombosScreen from '../screens/CombosScreen';
import DocumentsScreen from '../screens/DocumentsScreen';
import { fs, fw } from '../theme/typography';

const MAIN_TABS = ['dashboard', 'inventory', 'orders', 'outlet', 'hub'];

export default function AppNavigator() {
  const [currentScreen, setCurrentScreen] = useState('dashboard');
  // Main tabs stay mounted once opened so switching is instant (no remount/refetch).
  const [visited, setVisited] = useState({ dashboard: true });
  // `arg` is what a sub-screen needs to open: the id of the outlet being edited.
  const [screenArg, setScreenArg] = useState(null);
  // Back history: every screen the partner leaves is remembered, so Back returns to the screen they came from (not always Hub / Home).
  const stack = useRef([]); // [{ key, arg }], oldest first
  const now = useRef({ key: 'dashboard', arg: null });
  const show = useCallback((key, arg) => {
    setVisited(v => (v[key] ? v : { ...v, [key]: true }));
    setScreenArg(arg);
    setCurrentScreen(key);
    now.current = { key, arg };
  }, []);
  const navigate = useCallback((key, arg = null) => {
    const cur = now.current;
    if (cur.key === key) { if (cur.arg !== arg) show(key, arg); return; }
    const seen = stack.current.map(e => e.key).lastIndexOf(key);
    if (seen >= 0) stack.current = stack.current.slice(0, seen); // going back to a screen already in history: drop what came after it
    else stack.current.push(cur);
    show(key, arg);
  }, [show]);
  // A tapped order notification ("Order cancelled", "New order" ...) opens that order in the Orders tab.
  useEffect(() => onPushOpened(d => {
    if (!d?.orderMongoId || (d.type !== 'order_status' && d.type !== 'new_order')) return;
    navigate('orders', `order:${d.orderMongoId}:${d.orderId || ''}:${Date.now()}`); // the time makes a second tap on the same order open it again
  }), [navigate]);
  // Returns false when there is nothing to go back to (the app may then close).
  const goBack = useCallback(fallback => {
    const prev = stack.current.pop();
    if (prev) { show(prev.key, prev.arg); return true; }
    if (now.current.key === 'dashboard') return false;
    show(fallback || 'dashboard', null);
    return true;
  }, [show]);
  const { activeOrdersCount, reloadDashboard } = useRestaurant();
  const online = useOnline();
  const wasOffline = useRef(false);
  // When the connection comes back, everything on screen is read again at once instead of waiting for the next poll.
  useEffect(() => {
    if (!online) { wasOffline.current = true; return; }
    if (wasOffline.current) { wasOffline.current = false; reloadDashboard(); }
  }, [online, reloadDashboard]);
  const vocab = useVocab();
  const { isDark, colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  // The outlet form goes back to the outlet cards (the Outlet tab); a store has no cards tab, so it goes back to its one-card list.
  const editBack = vocab.isQc ? 'outlets' : 'outlet';

  // Sub-screens that are opened from Hub or Dashboard
  const isSubScreen = !MAIN_TABS.includes(currentScreen);

  // Android back: sub-screen -> Hub, another tab -> Home, and only from Home does it leave the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (currentScreen === 'dashboard') return false;
      if (currentScreen === 'inventory' && inventoryNav.get().category) { inventoryNav.close(); return true; }
      navigate(isSubScreen ? (currentScreen === 'outletEdit' ? editBack : 'hub') : 'dashboard');
      return true;
    });
    return () => sub.remove();
  }, [currentScreen, isSubScreen, navigate, editBack]);

  const getSubScreenTitle = () => {
    switch (currentScreen) {
      case 'earnings': return 'Earnings & Wallet';
      case 'outlet': return `${vocab.Outlet} Details`;
      case 'outlets': return vocab.isQc ? 'My Store' : 'My Outlets';
      case 'referral': return 'Refer & Earn';
      case 'rules': return 'Commission & Payouts';
      case 'combos': return 'Combos';
      case 'outletEdit': return `Edit ${vocab.Outlet}`;
      case 'timings': return vocab.isQc ? 'Store Operating Hours' : 'Operating Hours';
      case 'zones': return 'Delivery Zones & Radius';
      case 'menus': return vocab.isQc ? 'Products & Categories' : 'Full Menu & Categories';
      case 'offers': return 'Promotions & Coupons';
      case 'reviews': return 'Customer Ratings & Reviews';
      case 'complaints': return 'Customer Complaints & Claims';
      case 'returns': return 'Returns';
      case 'invoices': return 'Invoices & GST Reports';
      case 'bulkUpload': return vocab.isQc ? 'Upload Products from a Sheet' : 'Upload Menu from a Sheet';
      case 'cms': return 'Terms & Policies';
      case 'documents': return 'Documents';
      case 'settings': return 'Terminal & Sound Settings';
      case 'reports': return 'Daily Sales & Reports';
      case 'analytics': return 'Performance Analytics';
      case 'support': return 'Partner Helpdesk & Support';
      case 'feedback': return 'App Feedback';
      case 'notifications': return 'Order Alerts & Activity';
      default: return 'Details';
    }
  };

  const renderMainTab = key => {
    switch (key) {
      case 'dashboard': return <DashboardScreen onNavigate={navigate} />;
      case 'inventory': return <InventoryScreen />;
      // 'alert:<time>' comes from a new-order card's View: the list must show, not an order opened earlier
      case 'orders': return <OrdersScreen alertAt={typeof screenArg === 'string' && screenArg.startsWith('alert:') ? screenArg : null} openOrder={typeof screenArg === 'string' && screenArg.startsWith('order:') ? screenArg : null} />;
      case 'outlet': return vocab.isQc ? <OutletSetupScreen onNavigate={navigate} /> : <OutletsScreen onNavigate={navigate} />;
      case 'hub': return <StorefrontScreen onNavigate={navigate} />;
      default: return null;
    }
  };

  const renderSubScreen = () => {
    switch (currentScreen) {
      case 'earnings': return <EarningsWalletScreen />;
      case 'outlets': return <OutletsScreen onNavigate={navigate} />;
      case 'referral': return <ReferralScreen />;
      case 'rules': return <RulesScreen />;
      case 'combos': return <CombosScreen />;
      case 'outletEdit': return <OutletSetupScreen key={screenArg} outletId={screenArg} onNavigate={navigate} />;
      case 'menus': return <MenusScreen />;
      case 'offers': return <OffersCouponsScreen />;
      case 'zones': return <ZoneSetupScreen />;
      case 'reviews': return <ReviewsScreen />;
      case 'support': return <SupportScreen />;
      case 'feedback': return <FeedbackScreen />;
      case 'complaints': return <ComplaintsScreen />;
      case 'returns': return <ReturnsScreen />;
      case 'invoices': return <InvoicesTaxScreen />;
      case 'bulkUpload': return <BulkUploadScreen />;
      case 'cms': return <CMSPagesScreen />;
      case 'documents': return <DocumentsScreen />;
      case 'timings': return <RestaurantInfoScreen />;
      case 'settings': return <SettingsScreen />;
      case 'reports': return <ReportsScreen />;
      case 'analytics': return <AnalyticsScreen />;
      case 'notifications': return <NotificationsScreen />;
      default: return null;
    }
  };

  return (
    <View
      style={[
        styles.safeContainer,
        {
          backgroundColor: colors.surface,
          // The main tabs' gradient top bar reaches up under the status bar itself; the sub-screen bar does not.
          paddingTop: isSubScreen && currentScreen !== 'outletEdit' ? insets.top : 0,
          // Landscape / side cut-out: keep content clear of the cut-out and a side navigation bar.
          paddingLeft: insets.left,
          paddingRight: insets.right,
          // The keyboard overlays the window (edge to edge): lift the whole screen above it.
          paddingBottom: kb,
        },
      ]}
    >
      <StatusBar
        barStyle={isDark || !isSubScreen || currentScreen === 'outletEdit' ? 'light-content' : 'dark-content'}
        backgroundColor="transparent"
        translucent
      />

      {/* Top Header */}
      {isSubScreen && currentScreen !== 'outletEdit' ? (
        <View style={[styles.subHeader, { backgroundColor: colors.surface, borderBottomColor: colors.cardBorder }]}>
          <TouchableOpacity
            style={[styles.backBtn, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}
            onPress={() => goBack(currentScreen === 'outletEdit' ? editBack : 'hub')}
            activeOpacity={0.7}
          >
            <ArrowLeft color={colors.text} size={20} />
          </TouchableOpacity>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <AppText style={[styles.subHeaderTitle, { color: colors.text }]}>{getSubScreenTitle()}</AppText>
            <AppText style={[styles.subHeaderBackText, { color: colors.textSecondary }]}>
              {currentScreen === 'outletEdit' ? (vocab.isQc ? 'Tap to return to My store' : 'Tap to return to My outlets') : 'Tap to go back'}
            </AppText>
          </View>
        </View>
      ) : (
        <Header
          screen={currentScreen}
          flat={currentScreen === 'orders'}
          onOpenNotifications={() => navigate('notifications')}
          onOpenSupport={() => navigate('support')}
          onOpenProfile={() => navigate('hub')}
          onBack={() => goBack(currentScreen === 'outletEdit' ? editBack : 'dashboard')}
        />
      )}

      <OfflineBanner />

      {/* Screen Body */}
      <View style={styles.body}>
        {MAIN_TABS.map(key =>
          visited[key] ? (
            <View
              key={key}
              style={[styles.layer, currentScreen !== key && styles.hidden]}
            >
              {renderMainTab(key)}
            </View>
          ) : null,
        )}
        {isSubScreen && <View style={styles.layer}>{renderSubScreen()}</View>}
      </View>

      {kb === 0 && (
        <TabBar
          active={currentScreen === 'outletEdit' || currentScreen === 'outlets' ? 'outlet' : isSubScreen ? 'hub' : currentScreen}
          onSelect={navigate}
          ordersBadge={activeOrdersCount}
        />
      )}

      {/* A new order: rings and opens full screen over everything, whether the app was open, in the background, or closed. */}
      <OrderAlertOverlay onNavigate={navigate} />
      <OverlayPrompt what="a new order" />
    </View>
  );
}

const styles = StyleSheet.create({
  safeContainer: {
    flex: 1,
  },
  body: {
    flex: 1,
  },
  layer: {
    ...StyleSheet.absoluteFill,
  },
  hidden: {
    display: 'none',
  },
  subHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 3,
  },
  backBtn: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 5,
    elevation: 2,
  },
  subHeaderTitle: {
    fontSize: fs.amount,
    fontWeight: fw.bold,
    letterSpacing: -0.3,
  },
  subHeaderBackText: {
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
    marginTop: 1,
  },
});
