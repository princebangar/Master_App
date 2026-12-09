import React, { useCallback, useDeferredValue, useMemo, useState, useEffect, useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { haptic } from '../utils/haptics';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TAB_BAR_H, tabBarBottom } from '../utils/safeArea';
import {
  House,
  ClipboardList,
  Heart,
  User,
  LayoutGrid,
  CalendarCheck,
  Wrench,
} from 'lucide-react-native';
import { DeferredTheme, useTheme, useThemedStyles } from '../theme';
import { useIsFocused } from '@react-navigation/native';
import { useGuide } from './GuideContext';
import { useAuth } from './AuthContext';
import { goToTab, navigationRef } from './ref';
import { useActiveService } from './activeService';
import CategoryScreen from '../screens/CategoryScreen';
import ServicesCatalogScreen from '../screens/ServicesCatalogScreen';
import CartFlyLayer from '../components/CartFlyLayer';
import ActiveOrderTag from '../components/ActiveOrderTag';
import { FlightLayer } from '../components/SharedPhoto';
import OfflineBanner from '../components/OfflineBanner';
import Press from '../components/Pressable';
import HomeScreen from '../screens/HomeScreen';
import SplashScreen from '../screens/SplashScreen';
import { LoginScreen, SignupScreen } from '../screens/AuthScreens';
import { FoodScreen, RestaurantScreen } from '../screens/FoodScreens';
import { DishScreen } from '../screens/DishScreen';
import {
  GroceryScreen,
  TaxiScreen,
} from '../screens/GroceryServicesTaxi';
import ServicesScreen from '../screens/ServicesScreen';
import ServiceCategoriesScreen from '../screens/ServiceCategoriesScreen';
import ServiceDetailScreen from '../screens/ServiceDetailScreen';
import {
  CartScreen,
  OrdersScreen,
  BookingsScreen,
  WalletScreen,
  ProfileScreen,
} from '../screens/AccountScreens';
import WalletTxnScreen from '../screens/WalletTxnScreen';
import WishlistScreen from '../screens/WishlistScreen';
import { Store99Screen } from '../screens/Store99Screen';
import { FoodDishListScreen } from '../screens/FoodDishListScreen';
import { GrocerySellersScreen } from '../screens/GrocerySellersScreen';
import {
  CheckoutScreen,
  CouponsScreen,
  OrderSuccessScreen,
} from '../screens/CheckoutScreens';
import {
  OrderTrackingScreen,
  OrderDetailScreen,
} from '../screens/OrderScreens';
import { AddressesScreen, AddAddressScreen } from '../screens/AddressScreens';
import ServiceBookingScreen from '../screens/ServiceBookingScreen';
import ServiceBookingStatusScreen from '../screens/ServiceBookingStatusScreen';
import ServiceBookingReviewScreen from '../screens/ServiceBookingReviewScreen';
import ServiceBookingsScreen from '../screens/ServiceBookingsScreen';
import ParcelScreen from '../screens/ParcelScreen';
import OutstationScreen from '../screens/OutstationScreen';
import { RentalScreen, RentalBookScreen, RentalTripScreen, RentalQuoteScreen } from '../screens/RentalScreens';
import { TaxiTicketsScreen, TaxiNewTicketScreen, TaxiTicketScreen } from '../screens/TaxiSupportScreens';
import { ServiceTicketsScreen, ServiceNewTicketScreen, ServiceTicketScreen } from '../screens/ServiceSupportScreens';
import RideServicesScreen from '../screens/RideServicesScreen';
import RideChatScreen from '../screens/RideChatScreen';
import { NewTicketScreen, MyTicketsScreen } from '../screens/SupportTickets';
import {
  NotificationsScreen,
  HelpScreen,
  EditProfileScreen,
  AddMoneyScreen,
  ReferScreen,
} from '../screens/MoreScreens';
const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();
const BAR_PAD = 6;
const PILL_GAP = 3; // the pill is a little narrower than its slot, so it floats inside the bar
const tabIcons = {
  Home: House,
  Orders: ClipboardList,
  Wishlist: Heart,
  Profile: User,
  Category: LayoutGrid,
  Bookings: CalendarCheck,
  Catalog: Wrench, // the Services tab of the Services bar (named Catalog so it does not clash with the Services list screen)
};

const triggerHaptic = () => haptic('tab'); // 35 ms was still too faint on the test phone: now a firm 50 ms tick (utils/haptics.js)

// memo: the bar re-renders when the service changes, and the tabs that stay (Home, Profile) must not redraw their SVG icons for it.
// It gets one stable `open(name, index)` and the same route object, so nothing about it changes unless its own tab does.
const TabItem = React.memo(function TabItem({ route, focused, open, v, x, index }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const Icon = tabIcons[route.name] || House;
  const label = route.name === 'Catalog' ? 'Services' : route.name;
  // The tab under the sliding pill is white (the pill is solid), the others grey. Both colours are drawn, one over the other, and cross-faded
  // by how close the pill is (the same shared value that moves it, on the UI thread). Colouring by `focused` (React state, which only changes
  // after the new screen has been drawn) left the tab being left white on a white bar in light mode (it vanished) while the pill was already
  // on the next one (whose grey label sat on orange); dark mode hid it because the bar there is dark.
  const greyLayer = useAnimatedStyle(() => ({ opacity: 1 - Math.max(0, 1 - Math.abs(x.value - index)) }));
  const whiteLayer = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - Math.abs(x.value - index)) }));
  // the icon itself never changes shape or size; only its colour and the sliding pill behind it show the active tab

  // On arrival the icon pops up (a quick overshoot that settles back to its normal size) and a small dot appears under it.
  // The tab itself has already switched; this is only decoration, so it never delays anything.
  const pop = useSharedValue(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (focused) pop.value = withSequence(withTiming(1, { duration: 110 }), withSpring(0, { damping: 7, stiffness: 260, mass: 0.6 }));
  }, [focused, pop]);
  const iconAnim = useAnimatedStyle(() => ({
    transform: [{ translateY: -3 * pop.value }, { scale: 1 + 0.28 * pop.value }, { rotate: `${-8 * pop.value}deg` }],
  }));

  // The tab switches the instant the finger lands, not when it lifts, so even the lightest touch feels immediate.
  // onPress is kept for screen readers (their double-tap never sends a press-in); `pressed` stops one touch from firing twice,
  // however long the finger stays down. There is no time lock: quick taps from tab to tab must all count.
  const pressed = useRef(false);
  const fire = () => {
    if (focused) return; // already here: nothing to switch, no buzz
    open(route.name, index);
    triggerHaptic();
  };
  const onPressIn = () => {
    pressed.current = true;
    fire();
  };
  const onRelease = () => {
    if (pressed.current) {
      pressed.current = false; // this touch already switched on press-in
      return;
    }
    fire();
  };

  return (
    <Press
      key={route.key}
      style={s.tab}
      onPressIn={onPressIn}
      onPress={onRelease}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={route.name === 'Catalog' ? 'Services' : route.name}
    >
      <Animated.View style={[s.tabLayer, greyLayer]}>
        {/* the icon is drawn once into a GPU texture: the pill's spring changes the opacity of these layers every frame, and without the
            texture Android re-recorded each SVG every frame (3-11 ms per icon, 30-40 ms frames measured 28 Nov) */}
        <Animated.View style={iconAnim} renderToHardwareTextureAndroid>
          <Icon size={22} color={colors.textSecondary} strokeWidth={1.9} fill="none" />
        </Animated.View>
        <Text style={[s.label, { color: colors.textSecondary }]} numberOfLines={1}>
          {label}
        </Text>
      </Animated.View>
      {/* the active look: the service colour (red on Food, green on Dailyneeds) over the soft tinted pill */}
      <Animated.View pointerEvents="none" style={[s.tabLayer, StyleSheet.absoluteFill, whiteLayer]}>
        <Animated.View style={iconAnim} renderToHardwareTextureAndroid>
          <Icon size={22} color={v.ink} strokeWidth={2.4} fill={route.name === 'Wishlist' ? v.ink : 'none'} />
        </Animated.View>
        <Text style={[s.label, s.labelOn, { color: v.ink }]} numberOfLines={1}>
          {label}
        </Text>
      </Animated.View>
    </Press>
  );
});

// Which tabs the bar shows for the service being browsed (Home picks the service). Food: Home, Orders, Wishlist, Profile.
// Dailyneeds adds Category. Rides and Services: Home, Bookings, Profile. A tab that is open but not in the list (an order placed from Rides lands on
// Orders) is shown too, in its usual place, so the bar never has no active tab.
const BARS = {
  food: ['Home', 'Orders', 'Wishlist', 'Profile'],
  services: ['Home', 'Catalog', 'Bookings', 'Profile'],
  grocery: ['Home', 'Category', 'Orders', 'Wishlist', 'Profile'],
  taxi: ['Home', 'Bookings', 'Profile'],
};
// Tabs that need an account: a guest tapping one is sent to Login, and lands on that tab after logging in.
const LOGIN_TABS = ['Orders', 'Wishlist', 'Bookings', 'Profile'];
const TAB_ORDER = ['Home', 'Catalog', 'Category', 'Orders', 'Wishlist', 'Bookings', 'Profile'];

function TabBar({ state, navigation }) {
  const { user, requireAuth } = useAuth();
  const s = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  // the bar wears the colour of the service being browsed (Foodie-style): red on Food, green on Dailyneeds ...
  // `ink` is the readable text/icon colour for light or dark, `tint` the soft fill of the sliding pill
  const { colors } = useTheme();
  const service = useActiveService();
  // the colour follows a moment later (deferred): repainting every tab icon must not land on the frames of the Food <-> Dailyneeds switch
  const colorService = useDeferredValue(service);
  const vert = colors.verticals[colorService] || colors.verticals.food;
  const v = useMemo(() => ({ color: vert.color, tint: vert.tint, ink: vert.ink }), [vert]);
  const here = state.routeNames[state.index];
  const names = useMemo(() => {
    const base = BARS[service] || BARS.food;
    return base.includes(here) ? base : TAB_ORDER.filter(t => base.includes(t) || t === here);
  }, [service, here]);
  const shown = names.map(nm => state.routes.find(r => r.name === nm)).filter(Boolean);
  const at = Math.max(0, names.indexOf(here));
  const [w, setW] = useState(0);
  const n = shown.length;
  const slot = w > 0 ? (w - BAR_PAD * 2) / n : 0;
  const x = useSharedValue(at);
  const slide = useCallback(
    to => {
      x.value = withSpring(to, { damping: 15, stiffness: 380, mass: 0.7 }); // quick, with a small springy overshoot
    },
    [x],
  );
  // `here` and `n` too: a tab can leave the bar on a switch, leaving `at` unchanged while the pill was already sent to the old slot
  useEffect(() => {
    slide(at);
  }, [at, here, n, slide]);
  // The pill moves on the touch itself (UI thread), without waiting for the next screen to be drawn.
  const open = (name, i) => {
    if (!user && LOGIN_TABS.includes(name)) {
      requireAuth(() => navigation.navigate(name));
      return;
    }
    slide(i);
    navigation.navigate(name);
  };
  // the latest `open` through a ref, so the tabs can be memoised with one function that never changes
  const openRef = useRef(open);
  openRef.current = open;
  const press = useCallback((name, i) => openRef.current(name, i), []);
  const pill = useAnimatedStyle(() => ({
    // the spring overshoots; at the first / last tab that threw the pill out past the edge of the bar, so the position is clamped to the tabs
    transform: [{ translateX: BAR_PAD + PILL_GAP + Math.min(Math.max(x.value, 0), n - 1) * slot }],
  }), [n, slot]);
  // Draw the other tabs once, quietly, a few seconds after the app opens (one at a time), so the first visit to Orders / Wishlist /
  // Profile is a switch, not a build. They sit frozen until opened.
  useEffect(() => {
    const here = state.routeNames[state.index];
    const timers = state.routeNames
      .filter(name => name !== here)
      .map((name, i) =>
        setTimeout(() => {
          try { navigation.preload(name); } catch (_) {}
        }, 3200 + i * 500),
      );
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={[s.bar, { bottom: tabBarBottom(insets.bottom) }]} onLayout={e => setW(e.nativeEvent.layout.width)}>
      {slot > 0 ? (
        <Animated.View pointerEvents="none" style={[s.pill, { width: slot - PILL_GAP * 2, backgroundColor: v.tint }, pill]}>
          <View style={[s.pillDot, { backgroundColor: v.color }]} />
        </Animated.View>
      ) : null}
      {shown.map((r, i) => {
        const focused = at === i;
        return (
          <TabItem
            key={r.key}
            route={r}
            focused={focused}
            v={v}
            x={x}
            index={i}
            open={press}
          />
        );
      })}
    </View>
  );
}
// Each tab page is memoised, and told to IGNORE its props: none of them takes any, and the navigation/route props this navigator hands them are
// new objects on every tab switch, so a plain React.memo never held (measured 28 Nov: HomeScreen and Orders re-rendered on every switch, Orders
// alone about 280 ms). The pages still update from their own hooks and contexts.
const never = () => true;
// A tab that is not in front gets the new light/dark colours only after the open one is drawn (see DeferredTheme), so the toggle only waits for what is on screen.
const tabPage = Screen =>
  React.memo(function TabPage(props) {
    const focused = useIsFocused();
    // the same element every time: TabPage re-renders when focus flips, but the page itself must not (it takes no props)
    const page = useRef(null);
    if (!page.current) page.current = <Screen {...props} />;
    return (
      <DeferredTheme active={focused}>
        {page.current}
      </DeferredTheme>
    );
  }, never);
const TabHome = tabPage(HomeScreen);
const TabOrders = tabPage(OrdersScreen);
const TabCategory = tabPage(CategoryScreen);
const TabCatalog = tabPage(ServicesCatalogScreen);
const TabWishlist = tabPage(WishlistScreen);
const TabBookings = tabPage(BookingsScreen);
const TabProfile = tabPage(ProfileScreen);
function Tabs() {
  return (
    <Tab.Navigator
      backBehavior="history"
      tabBar={p => <TabBar {...p} />}
      // no freezing of tabs left behind: with it, fast switching left the bar on one tab and the screen stuck on another (Android)
      screenOptions={{ headerShown: false, freezeOnBlur: false }}
    >
      <Tab.Screen name="Home" component={TabHome} />
      <Tab.Screen name="Orders" component={TabOrders} />
      <Tab.Screen name="Category" component={TabCategory} />
      <Tab.Screen name="Catalog" component={TabCatalog} />
      <Tab.Screen name="Wishlist" component={TabWishlist} />
      <Tab.Screen name="Bookings" component={TabBookings} />
      <Tab.Screen name="Profile" component={TabProfile} />
    </Tab.Navigator>
  );
}
/** Splash plays over the navigator and fades out to reveal Home as a guest; Login is pushed only when an action needs an account. */
export default function RootNavigator() {
  const s = useThemedStyles(makeStyles);
  const [ready, setReady] = useState(false);
  const [splashDone, setSplashDone] = useState(false);
  const { showGuideIfFirstTime } = useGuide();
  const { user } = useAuth();
  const onReveal = useCallback(() => setReady(true), []);
  const onDone = useCallback(() => setSplashDone(true), []);
  // The guide spotlights real Home elements and is for a customer who has just logged in: it opens Home and shows once (it is remembered on the phone).
  useEffect(() => {
    if (!user || !splashDone) return undefined;
    const t = setTimeout(() => {
      // a tapped notification may already have opened a screen over Home (an order chat): leave the customer there
      const top = navigationRef.getRootState()?.routes?.slice(-1)[0]?.name;
      if (top && top !== 'Tabs') return;
      goToTab('Home');
      showGuideIfFirstTime();
    }, 900);
    return () => clearTimeout(t);
  }, [user, splashDone, showGuideIfFirstTime]);
  return (
    <View style={s.root}>
      {ready && <AppStack />}
      {!splashDone && <SplashScreen onReveal={onReveal} onDone={onDone} />}
      {/* the add-to-cart ripple and the photo that flies into the cart bar draw over everything */}
      <CartFlyLayer />
      <FlightLayer />
      {splashDone ? <ActiveOrderTag /> : null}
      <OfflineBanner />
    </View>
  );
}
function AppStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, freezeOnBlur: true }}>
      <Stack.Screen name="Tabs" component={Tabs} />
      <Stack.Screen name="Food" component={FoodScreen} />
      <Stack.Screen name="Restaurant" component={RestaurantScreen} options={{ animation: 'fade' }} getId={({ params }) => (params && params.id ? String(params.id) : undefined)} />
      <Stack.Screen name="Taxi" component={TaxiScreen} />
      <Stack.Screen name="Parcel" component={ParcelScreen} />
      <Stack.Screen name="Outstation" component={OutstationScreen} />
      <Stack.Screen name="Rental" component={RentalScreen} />
      <Stack.Screen name="RentalBook" component={RentalBookScreen} />
      <Stack.Screen name="RentalTrip" component={RentalTripScreen} />
      <Stack.Screen name="RentalQuote" component={RentalQuoteScreen} />
      <Stack.Screen name="TaxiTickets" component={TaxiTicketsScreen} />
      <Stack.Screen name="TaxiNewTicket" component={TaxiNewTicketScreen} />
      <Stack.Screen name="TaxiTicket" component={TaxiTicketScreen} />
      <Stack.Screen name="ServiceTickets" component={ServiceTicketsScreen} />
      <Stack.Screen name="ServiceNewTicket" component={ServiceNewTicketScreen} />
      <Stack.Screen name="ServiceTicket" component={ServiceTicketScreen} />
      <Stack.Screen name="RideServices" component={RideServicesScreen} />
      <Stack.Screen name="RideChat" component={RideChatScreen} />
      {/* the 99 Store is a section of the Food tab; "View All" there opens this */}
      <Stack.Screen name="Store99" component={Store99Screen} />
      <Stack.Screen name="FoodDishList" component={FoodDishListScreen} />
      <Stack.Screen name="GrocerySellers" component={GrocerySellersScreen} />
      <Stack.Screen name="Services" component={ServicesScreen} />
      <Stack.Screen name="ServiceCategories" component={ServiceCategoriesScreen} />
      <Stack.Screen name="ServiceDetail" component={ServiceDetailScreen} getId={({ params }) => (params && params.id ? String(params.id) : undefined)} />
      <Stack.Screen name="Grocery" component={GroceryScreen} options={{ animation: 'fade' }} getId={({ params }) => (params && params.id ? String(params.id) : undefined)} />
      <Stack.Screen name="Dish" component={DishScreen} options={{ animation: 'fade' }} />
      <Stack.Screen name="Cart" component={CartScreen} />
      <Stack.Screen name="Checkout" component={CheckoutScreen} />
      <Stack.Screen name="Coupons" component={CouponsScreen} />
      <Stack.Screen
        name="OrderSuccess"
        component={OrderSuccessScreen}
        options={{ gestureEnabled: false }}
      />
      <Stack.Screen name="OrderTracking" component={OrderTrackingScreen} getId={({ params }) => (params && params.id ? String(params.id) : undefined)} />
      <Stack.Screen name="OrderDetail" component={OrderDetailScreen} getId={({ params }) => (params && params.id ? String(params.id) : undefined)} />
      <Stack.Screen name="Addresses" component={AddressesScreen} />
      <Stack.Screen name="AddAddress" component={AddAddressScreen} />
      <Stack.Screen name="ServiceBooking" component={ServiceBookingScreen} />
      <Stack.Screen name="ServiceBookingReview" component={ServiceBookingReviewScreen} />
      <Stack.Screen name="ServiceBookingStatus" component={ServiceBookingStatusScreen} getId={({ params }) => (params && params.id ? String(params.id) : undefined)} />
      <Stack.Screen name="ServiceBookings" component={ServiceBookingsScreen} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />
      <Stack.Screen name="Help" component={HelpScreen} />
      <Stack.Screen name="NewTicket" component={NewTicketScreen} />
      <Stack.Screen name="MyTickets" component={MyTicketsScreen} />
      <Stack.Screen name="EditProfile" component={EditProfileScreen} />
      <Stack.Screen name="AddMoney" component={AddMoneyScreen} />
      <Stack.Screen name="Refer" component={ReferScreen} />
      <Stack.Screen name="Wallet" component={WalletScreen} />
      <Stack.Screen name="WalletTxn" component={WalletTxnScreen} getId={({ params }) => (params && params.id ? String(params.id) : undefined)} />
      <Stack.Screen
        name="Login"
        component={LoginScreen}
        options={{ presentation: 'modal' }}
      />
      <Stack.Screen name="Signup" component={SignupScreen} />
    </Stack.Navigator>
  );
}
const makeStyles = colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  // floating white bar (Foodie-style): rounded, soft shadow, a tinted pill that springs to the open tab
  bar: {
    position: 'absolute',
    left: 16,
    right: 16,
    height: TAB_BAR_H,
    borderRadius: 26,
    backgroundColor: colors.surface,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: BAR_PAD,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 14,
  },
  pill: {
    position: 'absolute',
    left: 0,
    top: 7,
    height: TAB_BAR_H - 16, // 7 above and below, inside the 1px border
    borderRadius: 20,
    alignItems: 'center',
  },
  // a short bar at the top of the pill, in the service colour
  pillDot: { position: 'absolute', top: 0, width: 18, height: 3, borderBottomLeftRadius: 2, borderBottomRightRadius: 2 },
  tab: { flex: 1, height: TAB_BAR_H, alignItems: 'center', justifyContent: 'center', gap: 0 },
  tabLayer: { alignItems: 'center', justifyContent: 'center', gap: 2 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: '600' },
  labelOn: { fontWeight: '800' },
});
