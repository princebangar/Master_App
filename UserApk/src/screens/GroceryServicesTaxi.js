import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import AnimatedChip from '../components/AnimatedChip';
import ChipRail from '../components/ChipRail';
import { useIsFocused, useNavigation, useFocusEffect, useRoute } from '@react-navigation/native';
import { useHardwareBack } from '../hooks/useHardwareBack';
import RidePriceSheet from '../components/RidePrice';
import { VehicleList, VehicleListSkeleton, ExploreRides, PlaceList, DriverMarker, LabelPin, VehicleImage, usePlaceChips, useVehicleEtas } from '../components/RidesHome';
import { decodePolyline } from '../components/LiveMap';
import { tripPadding } from '../utils/mapFit';
import { timeSlots, dayLabel, whenLabel } from '../utils/schedule';
import {
  View,
  Text,
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import MapView, { Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Sparkles,
  Snowflake,
  Droplets,
  Zap,
  Star,
  Clock,
  MapPin,
  Navigation,
  ShoppingBasket,
  Car,
  AlertCircle,
  ArrowLeft,
  ChevronRight,
  Percent,
  LocateFixed,
  Search,
  X,
  Banknote,
  CreditCard,
  Tag,
  Wallet as WalletIcon,
} from 'lucide-react-native';
import { useTheme, useThemedStyles, useVertical, radius, shadow } from '../theme';
import { useMapStyle, ROUTE_LINE, ROUTE_EDGE } from '../theme/mapStyle';
import { resetOverTabs } from '../navigation/ref';
import Field from '../components/Field';
import { TextInput as PaperInput } from 'react-native-paper';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import { ScreenHeader, SearchBox, GoldButton } from '../components/Common';
import { Skeleton, EmptyState, ErrorState, BottomSheet } from '../components/Kit';
import { useAuth } from '../navigation/AuthContext';
import FloatingCartBar from '../components/FloatingCartBar';
import CustomizeSheet from '../components/CustomizeSheet';
import { ProgressiveList } from '../components/Later';
import GroceryFilters, { NO_FILTERS, applyGroceryFilters } from '../components/GroceryFilters';
import LocationPicker from '../components/LocationPicker';
import { useOrders } from '../navigation/OrdersContext';
import { useAddresses } from '../navigation/AddressContext';
import { useWallet } from '../navigation/WalletContext';
import { useWalletEnabled } from '../navigation/AppConfigContext';
import { useCart } from '../navigation/CartContext';
import { getQcCatalog, pointKey } from '../api/commerce';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { SellerHero, SellerInfo, SELLER_HERO_H } from '../components/SellerCard';
import { takeFlight, useFlightTarget, useSmoothBack, FLIGHT_MS } from '../components/SharedPhoto';
import { ProductCard } from '../components/GroceryCards';
import { useAppConfig } from '../navigation/AppConfigContext';
import {
  listVehicleTypes,
  quoteRide,
  rideRoute,
  nearbyDrivers,
  bookRide,
  activeRide,
} from '../api/taxi';
import { newIdempotencyKey } from '../api/client';
import { useAsync } from '../hooks/useAsync';
import { usePullRefresh } from '../hooks/usePullRefresh';
import AppRefreshControl from '../components/AppRefreshControl';
import { getCurrentCoords, reverseGeocode, searchPlaces } from '../utils/geo';
import { formatINR } from '../utils/pricing';
function Hero({ title, sub, colorsArr, image }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.hero}>
      <NetImage uri={image} style={StyleSheet.absoluteFill} />
      <LinearGradient
        colors={colorsArr}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={StyleSheet.absoluteFill}
      />
      <Text style={s.heroTitle}>{title}</Text>
      <Text style={s.heroSub}>{sub}</Text>
    </View>
  );
}
function CatCircle({ Icon, image, label, tint, on, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <Press onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!on }} style={{ alignItems: 'center', width: 66 }}>
      <View style={[s.catCircle, { backgroundColor: tint + '22' }, on && { borderWidth: 2, borderColor: colors.primary }]}>
        {image ? <NetImage uri={image} style={{ width: '100%', height: '100%' }} /> : <Icon size={24} color={tint} />}
      </View>
      <Text style={s.catText} numberOfLines={2}>
        {label}
      </Text>
    </Press>
  );
}
export function GroceryScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('grocery');
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const cw = (width - 32 - 12) / 2;
  const { count } = useCart();
  const storeId = useRoute().params?.storeId || ''; // set when a seller card on Home was tapped
  const nav = useNavigation();
  // the seller card's photo on Home flies to this page's photo, and back when the page closes (same flight as a dish page)
  const flight0 = useRef(takeFlight(storeId)).current;
  const flightTarget = useFlightTarget(SELLER_HERO_H, 24);
  // while the photo is flying only the cheap top is on screen; the product cards are drawn once it has landed (no dropped frames)
  const [landed, setLanded] = useState(!flight0);
  useEffect(() => {
    if (landed) return undefined;
    const t = setTimeout(() => setLanded(true), FLIGHT_MS + 80);
    return () => clearTimeout(t);
  }, [landed]);
  const pageFade = useSmoothBack(nav, flight0, flightTarget);
  const { point } = useDeliveryPoint(true); // without a chosen seller the shelf is that of a store serving the delivery point
  const catalog = useAsync(storeId ? `qc:catalog:${storeId}` : `qc:catalog:@${pointKey(point)}`, () => getQcCatalog(storeId || undefined, point));
  const [q, setQ] = useState('');
  const pull = usePullRefresh(() => [catalog.reload()]);
  const { grocery } = useAppConfig(); // the admin's words for this screen
  const route = useRoute();
  const offersOnly = !!route.params?.offers;
  const [cat, setCat] = useState(route.params?.cat || null); // the Category tab opens the list on one category
  const [choosing, setChoosing] = useState(null);
  const store = catalog.data?.store || null;
  const storeRef = useMemo(
    () => (store ? { id: store.id, name: store.name, vertical: 'qc', rating: store.rating, time: store.time } : null),
    [store],
  );
  const products = useMemo(() => catalog.data?.products || [], [catalog.data]);
  // the first products' photos are fetched while the seller's photo is still flying in, so the cards show their pictures at once (no grey block fading in)
  useEffect(() => {
    products.slice(0, 8).forEach(p => p.image && Image.prefetch(p.image).catch(() => {}));
  }, [products]);
  // sort by price, a price range, offers only; "Top Offers > View All" opens it with every discounted product (any discount), biggest first
  const [flt, setFlt] = useState(() => (route.params?.offers ? { ...NO_FILTERS, minOff: 1, sort: 'disc' } : NO_FILTERS));
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let base = products.filter(
      p =>
        (!cat || p.category === cat) &&
        (!offersOnly || p.available !== false) && // "Top Offers > View All": the same products as the Home rail (it hides unavailable ones)
        (!needle || p.name.toLowerCase().includes(needle)),
    );
    return applyGroceryFilters(base, flt);
  }, [products, q, cat, flt, offersOnly]);
  const cats = useMemo(() => [...new Set(products.map(p => p.category).filter(Boolean))], [products]);
  // the categories lead the filter row: one row, like Food
  const catChips = cats.length > 1
    ? [null, ...cats].map(c => {
        const on = (cat || null) === c;
        return (
          <AnimatedChip
            key={c || 'all'}
            on={on}
            onPress={() => setCat(c)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            style={s.chip}
            idleBg={colors.surface}
            idleBorder={colors.border}
            onBg={v.color}
            onBorder={v.color}
          >
            <Text style={[s.chipText, on && { color: v.onColor }]} numberOfLines={1}>{c || 'All'}</Text>
          </AnimatedChip>
        );
      })
    : null;
  const clear = () => {
    setQ('');
    setCat(null);
    setFlt(NO_FILTERS);
  };
  const bottomPad = 40 + (count > 0 ? 90 : 0);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Animated.View style={[{ flex: 1 }, pageFade]}>
      <ScrollView
        refreshControl={<AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: bottomPad }}
      >
        {/* the seller first: the photo (the one that flew in), then who you are buying from */}
        <Animated.View entering={flight0 ? FadeIn.delay(Math.round(FLIGHT_MS * 0.8)).duration(420) : undefined}>
          <SellerHero store={store} photo={flight0?.uri || products.find(p => p.image)?.image || ''} top={insets.top + 12} onBack={() => nav.goBack()} />
        </Animated.View>
        <Animated.View entering={flight0 ? FadeInDown.delay(260).duration(480) : undefined}>
          <SellerInfo store={store} productCount={products.length} photo={products.find(p => p.image)?.image || ''} />
        </Animated.View>
        <View style={s.page}>
        <View style={{ height: 16 }} />
        <SearchBox
          placeholder={grocery?.searchHint || 'Search for products...'}
          value={q}
          onChangeText={setQ}
        />
        <View style={{ height: 8 }} />
        {(catalog.loading && !catalog.data) || (!landed && catalog.data) ? (
          <View
            style={[s.grid, { marginTop: 16 }]}
            accessibilityRole="progressbar"
            accessibilityLabel="Loading products"
          >
            {[0, 1, 2, 3].map(i => (
              <Skeleton key={i} width={cw} height={210} rounded={radius.md} />
            ))}
          </View>
        ) : catalog.error && !catalog.data ? (
          <ErrorState
            title="Could not load the store"
            body={catalog.error}
            onAction={catalog.reload}
          />
        ) : !store ? (
          <EmptyState
            icon={ShoppingBasket}
            title="The store is not open yet"
            body={catalog.data?.message || 'Groceries will be available here as soon as the store is set up in your area.'}
            actionLabel="Refresh"
            onAction={catalog.reload}
          />
        ) : (
          <>
            {!store.open && (
              <Text style={s.closedNote}>
                The store is closed right now. You can browse, but ordering is
                paused.
              </Text>
            )}
            <Text style={s.h}>{cat || grocery?.listHeading || 'Products'}</Text>
            <GroceryFilters value={flt} onChange={setFlt} count={list.length} lead={catChips} leadActiveKey={cat || 'all'} hintKey="seller-chips" />
            {list.length === 0 ? (
              <EmptyState
                icon={ShoppingBasket}
                title="No products found"
                body="Try another name or filter."
                actionLabel="Clear search"
                onAction={clear}
                compact
              />
            ) : (
              <View style={s.grid}>
                {/* the products are drawn a few at a time (the whole catalogue at once was a 13,000 px page: ~half a second frozen on opening) */}
                <ProgressiveList
                  key={`${cat || ''}|${JSON.stringify(flt)}`}
                  items={list}
                  start={4}
                  step={2}
                  ms={60}
                  render={(p, i) => (
                    <ProductCard
                      key={p.id}
                      index={i}
                      p={p}
                      store={storeRef}
                      width={cw}
                      closed={!store.open}
                      onOpen={() => nav.navigate('Dish', { id: p.id, storeId: store.id, dish: p, vertical: 'qc' })}
                      onChoose={setChoosing}
                    />
                  )}
                />
              </View>
            )}
          </>
        )}
        </View>
      </ScrollView>
      </Animated.View>
      <FloatingCartBar bottomOffset={16 + insets.bottom} />
      <CustomizeSheet
        dish={choosing}
        store={storeRef}
        visible={!!choosing}
        onClose={() => setChoosing(null)}
      />
    </View>
  );
}
const INDORE = { lat: 22.7196, lng: 75.8577 };
const shortText = a =>
  a?.road
    ? [a.road, a.area, a.city].filter(Boolean).join(', ')
    : (a?.text || '').split(',').slice(0, 3).join(',').trim();

export function TaxiScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { user, requireAuth } = useAuth();
  const { addresses, selected } = useAddresses();
  const { balance } = useWallet();
  const { addOrder } = useOrders();
  const map = useRef(null);
  const route = useRoute();
  const v = useVertical('taxi');

  // Home's "Where to?" card can hand over a destination (a saved or recent place); it is the same as picking it here.
  const startDrop = route.params?.drop;
  const [pickup, setPickup] = useState(null);
  const [drop, setDrop] = useState(startDrop && startDrop.lat != null ? { lat: startDrop.lat, lng: startDrop.lng, text: startDrop.text } : null);
  const [dropText, setDropText] = useState(startDrop?.text || '');
  const [suggest, setSuggest] = useState([]);
  const [picking, setPicking] = useState(null);
  const [locating, setLocating] = useState(true);
  const [locError, setLocError] = useState('');
  const [vehicleId, setVehicleId] = useState(route.params?.vehicleId || '');
  const [method, setMethod] = useState('cod');
  const [when, setWhen] = useState(null); // null = pick me up now; otherwise the pickup time (ms) of a ride booked for later
  const [whenDay, setWhenDay] = useState(0); // which day's times the sheet shows (0 = today)
  const [quote, setQuote] = useState({ loading: false, error: '', data: null });
  const [near, setNear] = useState({ count: 0, etaMinutes: null, drivers: [] });
  const [booking, setBooking] = useState(false);
  const [bookError, setBookError] = useState('');
  // up to 3 places the ride passes on the way: { lat, lng, text }; "Try again" on a ride nobody took hands its stops back
  const [stops, setStops] = useState(() =>
    startDrop && Array.isArray(route.params?.stops) ? route.params.stops.filter(p => p && p.lat != null && p.lng != null).slice(0, 3) : [],
  );
  const [pricing, setPricing] = useState(false); // the "set a price that works for you" sheet, opened by Book
  const [confirming, setConfirming] = useState(false); // the Confirm Booking page, between choosing a ride and booking it
  const [couponText, setCouponText] = useState('');
  const [coupon, setCoupon] = useState({ checking: false, error: '', applied: null }); // applied: { code, total }
  const bookingRef = useRef(false);
  const attemptKey = useRef(newIdempotencyKey());
  const quoteSeq = useRef(0);
  const navigation = useNavigation();
  const mapStyle = useMapStyle();
  const [sheetH, setSheetH] = useState(300);
  const [searching, setSearching] = useState(false);
  useHardwareBack(searching, () => setSearching(false));
  const [mapReady, setMapReady] = useState(false);
  const [road, setRoad] = useState({ key: '', path: [], failed: false });

  // A customer who already has a ride goes straight to it.
  useFocusEffect(
    useCallback(() => {
      if (!user) return undefined;
      let alive = true;
      activeRide()
        .then(r => {
          if (alive && r) {
            addOrder(r);
            resetOverTabs('OrderTracking', { id: r.id, type: 'ride' });
          }
        })
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [user, addOrder]),
  );

  // Pickup starts at the phone's position.
  const locateMe = useCallback(async () => {
    setLocating(true);
    setLocError('');
    try {
      const c = await getCurrentCoords('set your pickup', { fast: true });
      // the pin and the fares do not wait for the street name
      setPickup({ ...c, text: 'Current location' });
      setLocating(false);
      reverseGeocode(c.lat, c.lng)
        .then(a => {
          const text = shortText(a);
          // only fill the name in if the customer has not picked another pickup meanwhile
          if (text) setPickup(p => (p && p.lat === c.lat && p.lng === c.lng ? { ...p, text } : p));
        })
        .catch(() => {});
    } catch (e) {
      setLocError(e.message);
    } finally {
      setLocating(false);
    }
  }, []);
  useEffect(() => {
    locateMe();
  }, [locateMe]);

  // Typing in the drop box looks places up.
  useEffect(() => {
    const t = dropText.trim();
    if ((drop && t === drop.text) || t.length < 3) {
      setSuggest([]);
      return undefined;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      const r = await searchPlaces(t, pickup);
      if (alive) setSuggest((r || []).slice(0, 4));
    }, 450);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [dropText, drop, pickup]);

  const start = selected && Number.isFinite(selected.lat) && Number.isFinite(selected.lng) ? { lat: selected.lat, lng: selected.lng } : null;
  const here = pickup || start || INDORE;
  const vehicles = useAsync(
    `taxi:vehicles:${here.lat.toFixed(2)}:${here.lng.toFixed(2)}`,
    () => listVehicleTypes(here.lat, here.lng),
    { enabled: true }, // starts at once around the default point; re-asks when the pickup moves to another area
  );
  const list = useMemo(() => vehicles.data || [], [vehicles.data]);

  // Real fares, once there is a route and a signed-in customer.
  const ids = useMemo(() => list.map(v => v.id), [list]);
  const routeKey =
    pickup && drop
      ? `${pickup.lat},${pickup.lng}|${drop.lat},${drop.lng}|${stops.map(p => `${p.lat},${p.lng}`).join(';')}|${ids.join(',')}|${
          user ? 1 : 0
        }`
      : '';
  useEffect(() => {
    if (!routeKey || !user || !ids.length) {
      setQuote({ loading: false, error: '', data: null });
      return undefined;
    }
    const mine = ++quoteSeq.current;
    setQuote(cur => ({ ...cur, loading: true, error: '' }));
    quoteRide({ pickup, drop, stops, vehicleTypeIds: ids })
      .then(data => {
        if (mine !== quoteSeq.current) return;
        setQuote({ loading: false, error: '', data });
        setVehicleId(cur =>
          data.byVehicle[cur]?.available
            ? cur
            : ids.find(id => data.byVehicle[id]?.available) || '',
        );
      })
      .catch(e => {
        if (mine === quoteSeq.current)
          setQuote({ loading: false, error: e.message, data: null });
      });
    return () => {
      quoteSeq.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  // Cars near the pickup, for the map and the "away" time.
  const focused = useIsFocused(); // no polling for drivers while another screen is on top
  useEffect(() => {
    if (!pickup || !user || !focused) return undefined;
    let alive = true;
    const pull = () =>
      nearbyDrivers(pickup, vehicleId || undefined) // the chosen ride type only (every kind until one is chosen), each drawn as its own vehicle
        .then(d => alive && setNear(d))
        .catch(() => {});
    pull();
    const t = setInterval(pull, 5000); // the cars on the map move between polls
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [pickup, user, focused, vehicleId]);

  // The road between pickup and drop (the server asks Google for it); a straight line is drawn only if there is none.
  const pairKey = pickup && drop ? [pickup, ...stops, drop].map(p => `${p.lat},${p.lng}`).join('|') : '';
  useEffect(() => {
    if (!pairKey || !user) {
      setRoad({ key: '', path: [], failed: false });
      return undefined;
    }
    let alive = true;
    setRoad({ key: pairKey, path: [], failed: false });
    rideRoute({ pickup, drop, stops })
      .then(r => {
        if (!alive) return;
        const path = decodePolyline(r.polyline);
        setRoad({ key: pairKey, path, failed: path.length < 2 });
      })
      .catch(() => alive && setRoad({ key: pairKey, path: [], failed: true }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairKey, user]);
  const roadPath = road.key === pairKey && road.path.length > 1 ? road.path : null;

  // Keep the route in view (only once the map is ready: a move sent before that is dropped).
  useEffect(() => {
    if (!mapReady) return;
    const pts =
      roadPath ||
      [pickup, ...stops, drop].filter(Boolean).map(p => ({ latitude: p.lat, longitude: p.lng }));
    if (pts.length === 1)
      map.current?.animateToRegion(
        {
          latitude: pts[0].latitude,
          longitude: pts[0].longitude,
          latitudeDelta: 0.008,
          longitudeDelta: 0.008,
        },
        400,
      );
    if (pts.length >= 2) {
      // Frame the whole trip (both pins, the stops and the road) in the part of the map above the sheet; mapPadding already keeps
      // the sheet and the top bar out. A very short trip is not zoomed in past street level (only rooftops would show).
      const all = [...pts, ...[pickup, ...stops, drop].filter(Boolean).map(p => ({ latitude: p.lat, longitude: p.lng }))];
      const lats = all.map(p => p.latitude);
      const lngs = all.map(p => p.longitude);
      const latSpan = Math.max(...lats) - Math.min(...lats);
      const lngSpan = Math.max(...lngs) - Math.min(...lngs);
      if (latSpan < 0.004 && lngSpan < 0.004) {
        map.current?.animateToRegion(
          {
            latitude: (Math.min(...lats) + Math.max(...lats)) / 2,
            longitude: (Math.min(...lngs) + Math.max(...lngs)) / 2,
            latitudeDelta: 0.008,
            longitudeDelta: 0.008,
          },
          500,
        );
      } else {
        map.current?.fitToCoordinates(all, { edgePadding: tripPadding(width, height - insets.top - 72 - sheetH), animated: true });
      }
    }
  }, [pickup, drop, stops, sheetH, roadPath, mapReady, width, height, insets.top]);

  // Fares are being fetched, or are about to be (the request starts a moment after the vehicles arrive): never show "not available" for that gap.
  const loadingFares = vehicles.loading || quote.loading || (!!routeKey && !!user && ids.length > 0 && !quote.data && !quote.error);
  const qv = quote.data?.byVehicle[vehicleId];
  const fare = qv?.total || 0;
  const priceRange = !coupon.applied ? qv?.priceRange || null : null; // a coupon changes the fare the range is judged on, so the price is not offered then
  const walletOn = useWalletEnabled();
  const canWallet = walletOn && !!qv?.methods?.includes('online');
  const canCash = !!qv?.methods?.includes('cash');
  const canOnline = !!qv?.methods?.includes('online'); // UPI / card, paid after the ride
  const payMethods = [canCash ? 'cod' : null, canWallet ? 'wallet' : null, canOnline ? 'online' : null].filter(
    Boolean,
  );
  useEffect(() => {
    if (!qv) return;
    if (method === 'wallet' && (!canWallet || balance < fare))
      setMethod(canCash ? 'cod' : canOnline ? 'online' : 'wallet');
    if (method === 'online' && !canOnline) setMethod(canCash ? 'cod' : 'wallet');
    if (method === 'cod' && !canCash && canWallet) setMethod('wallet');
  }, [qv, method, canWallet, canCash, canOnline, balance, fare]);

  useEffect(() => {
    setCoupon({ checking: false, error: '', applied: null });
    setCouponText('');
  }, [vehicleId, pickup, drop]);
  const applyCoupon = async () => {
    const code = couponText.trim();
    if (!code || coupon.checking || !vehicleId) return;
    setCoupon({ checking: true, error: '', applied: null });
    try {
      const q = await quoteRide({ pickup, drop, stops, vehicleTypeIds: [vehicleId], promo: code });
      const total = q.byVehicle[vehicleId]?.total;
      if (total != null && total < fare) setCoupon({ checking: false, error: '', applied: { code, total } });
      else setCoupon({ checking: false, error: 'This coupon does not give a discount on this ride.', applied: null });
    } catch (e) {
      setCoupon({ checking: false, error: e.message || 'This coupon cannot be used.', applied: null });
    }
  };
  const setDropPoint = p => {
    setDrop(p);
    setDropText(p.text);
    setSuggest([]);
    setBookError('');
  };
  const picked = ({ lat, lng, address }) => {
    const p = { lat, lng, text: shortText(address) || 'Selected location' };
    if (picking === 'pickup') setPickup(p);
    else if (picking === 'stop') setStops(cur => [...cur, p].slice(0, 3));
    else setDropPoint(p);
    setPicking(null);
    setBookError('');
  };

  const book = offered => {
    if (bookingRef.current || !pickup || !drop || !vehicleId) return;
    requireAuth(async () => {
      if (bookingRef.current) return;
      bookingRef.current = true;
      setBooking(true);
      setBookError('');
      try {
        const ride = await bookRide(
          {
            pickup,
            drop,
            stops,
            pickupAddress: pickup.text,
            dropAddress: drop.text,
            vehicleTypeId: vehicleId,
            paymentMethod: method === 'wallet' ? 'wallet' : method === 'online' ? 'online' : 'cash',
            promo: coupon.applied?.code,
            scheduledAt: when ? new Date(when).toISOString() : undefined,
            offeredFare: typeof offered === 'number' && offered !== priceRange?.suggested ? offered : undefined,
          },
          attemptKey.current,
        );
        attemptKey.current = newIdempotencyKey();
        setPricing(false);
        addOrder(ride);
        resetOverTabs('OrderTracking', { id: ride.id, type: 'ride' }); // straight to the searching screen, no "requested" page in between
      } catch (e) {
        const rideId = e.data?.details?.rideId;
        if (e.status === 409 && rideId) {
          resetOverTabs('OrderTracking', { id: rideId, type: 'ride' });
          return;
        }
        setBookError(e.message);
        setPricing(false);
      } finally {
        bookingRef.current = false;
        setBooking(false);
      }
    });
  };

  const chosen = list.find(v => v.id === vehicleId);
  const pickupLabel = locating
    ? 'Finding your location...'
    : pickup?.text || 'Choose pickup';
  const reason = !pickup
    ? 'Set your pickup to book.'
    : !drop
    ? 'Enter where you are going to book.'
    : user && !vehicleId && !loadingFares
    ? quote.error || 'No vehicle is available for this trip.'
    : '';
  const ready = !!pickup && !!drop && !!vehicleId && !loadingFares && !!user;
  const places = usePlaceChips({ addresses });
  const etas = useVehicleEtas(list, user && pickup ? pickup : null);
  const fareSkeleton = <VehicleListSkeleton count={Math.max(list.length, 4)} />;
  const openSearch = () => {
    setStops([]);
    setDrop(null);
    setSearching(true);
  };
  const chooseDrop = p => {
    setDropPoint(p);
    setSearching(false);
  };
  const goBack = () => {
    if (drop) {
      setDrop(null);
      setDropText('');
      setStops([]);
    } else navigation.goBack();
  };
  const dropMinutes = quote.data ? quote.data.minutes + (etas[vehicleId] ?? 0) : 0;
  const dropAt = dropMinutes
    ? new Date(Date.now() + dropMinutes * 60000)
        .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
        .toLowerCase()
    : '';

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <MapView
        ref={map}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        initialRegion={{
          latitude: here.lat,
          longitude: here.lng,
          latitudeDelta: 0.01,
          longitudeDelta: 0.01,
        }}
        customMapStyle={mapStyle}
        onMapReady={() => setMapReady(true)}
        mapPadding={{ top: insets.top + 72, right: 0, bottom: sheetH, left: 0 }}
        toolbarEnabled={false}
        showsUserLocation
        showsMyLocationButton={false}
        showsCompass={false}
      >
        {pickup ? (
          <LabelPin
            coordinate={{ latitude: pickup.lat, longitude: pickup.lng }}
            label={drop ? pickup.text : 'Pickup Point'}
            variant={drop ? 'bubble' : 'point'}
            color={colors.success}
            onPress={() => setPicking('pickup')}
          />
        ) : null}
        {drop ? (
          <LabelPin
            coordinate={{ latitude: drop.lat, longitude: drop.lng }}
            label={drop.text}
            color={colors.danger}
            onPress={openSearch}
          />
        ) : null}
        {stops.map((p, i) => (
          <LabelPin key={`stop-${i}`} coordinate={{ latitude: p.lat, longitude: p.lng }} label={`Stop ${i + 1}: ${p.text}`} color={colors.text} onPress={() => setStops(cur => cur.filter((_, j) => j !== i))} />
        ))}
        {roadPath ? (
          <>
            {/* a light edge under the dark line keeps the route readable on any map colour */}
            {/* separate keys: a reused native line keeps its old dash pattern, so the road would be drawn dotted */}
            <Polyline key="road-edge" coordinates={roadPath} strokeColor={ROUTE_EDGE} strokeWidth={10} lineJoin="round" lineCap="round" zIndex={1} />
            <Polyline key="road" coordinates={roadPath} strokeColor={ROUTE_LINE} strokeWidth={5} lineJoin="round" lineCap="round" zIndex={2} />
          </>
        ) : pickup && drop && road.failed ? (
          <>
            <Polyline
              key="dash-edge"
              coordinates={[
                { latitude: pickup.lat, longitude: pickup.lng },
                { latitude: drop.lat, longitude: drop.lng },
              ]}
              strokeColor={ROUTE_EDGE}
              strokeWidth={7}
              lineDashPattern={[12, 10]}
              zIndex={1}
            />
            <Polyline
              key="dash"
              coordinates={[
                { latitude: pickup.lat, longitude: pickup.lng },
                { latitude: drop.lat, longitude: drop.lng },
              ]}
              strokeColor={ROUTE_LINE}
              strokeWidth={4}
              lineDashPattern={[12, 10]}
              zIndex={2}
            />
          </>
        ) : null}
        {near.drivers.filter(d => !vehicleId || d.vehicleTypeId === vehicleId).map(d => (
          <DriverMarker
            key={d.id}
            coordinate={{ latitude: d.lat, longitude: d.lng }}
            vehicle={list.find(x => x.id === d.vehicleTypeId) || chosen || list[0]}
          />
        ))}
      </MapView>

      {drop && quote.data && (quote.data.distanceKm || quote.data.minutes) ? (
        <View style={[s.txTrip, { top: insets.top + 16 }]} pointerEvents="none" accessibilityLabel={`${quote.data.distanceKm} kilometres, ${quote.data.minutes} minutes`}>
          <Text style={s.txTripKm}>{quote.data.distanceKm} km</Text>
          <Text style={s.txTripMin}>≈ {quote.data.minutes} min</Text>
        </View>
      ) : null}
      {locating && !pickup ? (
        <View style={[s.txLocating, { top: insets.top + 12 }]} accessibilityRole="progressbar" accessibilityLabel="Finding your location">
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={s.txLocatingText}>Finding your location</Text>
        </View>
      ) : null}
      <Press
        feel
        onPress={goBack}
        accessibilityLabel="Back"
        style={[s.txRound, s.txBack, { top: insets.top + 12 }]}
      >
        <ArrowLeft size={22} color={colors.text} />
      </Press>
      {drop && stops.length < 3 ? (
        <Press feel onPress={() => setPicking('stop')} accessibilityRole="button" accessibilityLabel="Add a stop" style={[s.txAddStop, { bottom: sheetH + 12 }]}>
          <Navigation size={18} color={colors.text} />
          <Text style={s.txAddStopText}>Add stop</Text>
        </Press>
      ) : null}
      <Press
        feel
        onPress={locateMe}
        accessibilityLabel="Go to my location"
        style={[s.txRound, s.txLocate, { bottom: sheetH + 12 }]}
      >
        <LocateFixed size={22} color={colors.primary} />
      </Press>

      {!drop ? (
        <Press
          feel
          onPress={() => setPicking('pickup')}
          accessibilityLabel={`Pickup ${pickupLabel}. Tap to change`}
          style={[s.txChip, { bottom: sheetH + 12 }]}
        >
          <View style={[s.routeDot, { backgroundColor: colors.success }]} />
          {locating && !pickup ? (
            <Skeleton width="70%" height={14} rounded={7} />
          ) : (
            <Text style={s.txChipText} numberOfLines={1}>
              {pickupLabel}
            </Text>
          )}
        </Press>
      ) : null}

      <View
        style={[s.txSheet, { paddingBottom: insets.bottom + 12, maxHeight: Math.round(height * (drop ? 0.7 : 0.52)) }]}
        onLayout={e => setSheetH(Math.round(e.nativeEvent.layout.height))}
      >
        <View style={[s.txHandle, { backgroundColor: colors.border }]} />
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={s.txBody}
        >
          {!drop ? (
            <>
              <View>
                <Press
                  feel
                  onPress={openSearch}
                  accessibilityLabel="Where do you want to go? Search a destination"
                  style={[s.txSearchPill, { borderColor: colors.border }]}
                >
                  <Search size={20} color={colors.text} />
                  <Text style={s.txSearchText}>Where do you want to go?</Text>
                </Press>
                <LinearGradient
                  pointerEvents="none"
                  colors={[v.color + '00', v.color, v.color + '00']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={s.txGlow}
                />
              </View>
              {locError ? (
                <View style={s.inline} accessibilityLiveRegion="polite">
                  <AlertCircle size={16} color={colors.danger} />
                  <Text style={s.inlineText}>{locError}</Text>
                  <Press onPress={locateMe} style={s.dropChip}>
                    <Text style={s.dropChipText}>Retry</Text>
                  </Press>
                </View>
              ) : null}
              {places.length > 0 ? (
                <View style={s.txPlaces}>
                  <PlaceList places={places} onPick={p => chooseDrop({ lat: p.lat, lng: p.lng, text: p.text })} />
                </View>
              ) : (
                <Text style={s.txHint}>Your saved and recent places will show up here.</Text>
              )}
              <ExploreRides
                list={list}
                loading={(!pickup || vehicles.loading) && !vehicles.error && !list.length}
                onPick={id => {
                  setVehicleId(id);
                  openSearch();
                }}
              />
            </>
          ) : (
            <>
              {!pickup ? (
                locating ? (
                  fareSkeleton
                ) : (
                  <ErrorState
                    compact
                    title="Cannot find your pickup"
                    body={locError || 'Choose where the ride should pick you up.'}
                    actionLabel="Choose pickup"
                    onAction={() => setPicking('pickup')}
                  />
                )
              ) : !user ? (
                <View style={s.txBlock}>
                  <Text style={s.txHint}>Log in to see fares for your trip and book a ride.</Text>
                  <GoldButton
                    title="Log in to see fares"
                    onPress={() => requireAuth(() => {})}
                    style={s.txBlockBtn}
                  />
                </View>
              ) : loadingFares ? (
                fareSkeleton
              ) : quote.error ? (
                <ErrorState
                  compact
                  title="Cannot show fares"
                  body={quote.error}
                  actionLabel="Change drop"
                  onAction={openSearch}
                />
              ) : vehicles.error && !list.length ? (
                <ErrorState
                  compact
                  title="Could not load vehicles"
                  body={vehicles.error}
                  onAction={vehicles.reload}
                />
              ) : !list.length ? (
                <EmptyState
                  compact
                  icon={Car}
                  title="No rides available"
                  body="No ride is available at this location right now."
                  actionLabel="Refresh"
                  onAction={vehicles.reload}
                />
              ) : (
                <VehicleList
                  list={list}
                  etas={Object.fromEntries(list.map(x => [x.id, etas[x.id] ?? null]))}
                  dropAt={dropAt}
                  selectedId={vehicleId}
                  fares={Object.fromEntries(list.map(x => [x.id, quote.data?.byVehicle[x.id]?.available ? quote.data.byVehicle[x.id].total : null]))}
                  available={Object.fromEntries(list.map(x => [x.id, !!quote.data?.byVehicle[x.id]?.available]))}
                  onPick={setVehicleId}
                />
              )}
              {bookError ? (
                <View style={s.inline} accessibilityLiveRegion="polite">
                  <AlertCircle size={16} color={colors.danger} />
                  <Text style={s.inlineText}>{bookError}</Text>
                </View>
              ) : null}
            </>
          )}
        </ScrollView>
        {drop ? (
          <View style={[s.txFooter, { borderTopColor: colors.border }]}>
            {!vehicleId && (!pickup || loadingFares) && user ? (
              <View style={s.txPayRow}>
                <Skeleton width={96} height={44} rounded={radius.pill} />
                <Skeleton width={136} height={44} rounded={radius.pill} />
              </View>
            ) : null}
            {vehicleId ? (
              <Press feel onPress={() => setConfirming('when')} accessibilityRole="button" accessibilityLabel={`Pickup time: ${when ? whenLabel(when) : 'Now'}. Change`} style={[s.whenRow, { borderColor: colors.border }]}>
                <Clock size={20} color={colors.text} />
                <Text style={s.rpText}>{when ? `Pickup ${whenLabel(when)}` : 'Pickup now'}</Text>
                <ChevronRight size={18} color={colors.text} />
              </Press>
            ) : null}
            {vehicleId && payMethods.length > 0 ? (
              <View style={[s.rpRow, { borderColor: colors.border }]}>
                <Press feel onPress={() => setConfirming('pay')} accessibilityRole="button" accessibilityLabel={`Payment: ${method === 'wallet' ? 'Wallet' : method === 'online' ? 'UPI or card' : 'Cash'}. Change`} style={s.rpHalf}>
                  {method === 'wallet' ? <WalletIcon size={20} color={colors.text} /> : method === 'online' ? <CreditCard size={20} color={colors.text} /> : <Banknote size={20} color={colors.text} />}
                  <Text style={s.rpText}>{method === 'wallet' ? 'Wallet' : method === 'online' ? 'UPI / Card' : 'Cash'}</Text>
                  <ChevronRight size={18} color={colors.text} />
                </Press>
                <View style={[s.rpDivider, { backgroundColor: colors.border }]} />
                <Press feel onPress={() => setConfirming('offers')} accessibilityRole="button" accessibilityLabel="Offers and coupon" style={s.rpHalf}>
                  <Percent size={20} color={coupon.applied ? colors.success : colors.text} />
                  <Text style={[s.rpText, coupon.applied && { color: colors.success }]} numberOfLines={1}>{coupon.applied ? `${coupon.applied.code} applied` : 'Offers'}</Text>
                  <ChevronRight size={18} color={colors.text} />
                </Press>
              </View>
            ) : null}
            {reason ? <Text style={s.reason}>{reason}</Text> : null}
            <GoldButton
              title={booking ? 'Booking...' : chosen ? `${when ? 'Schedule' : 'Book'} ${chosen.name}` : 'Book Ride'}
              onPress={() => (priceRange ? setPricing(true) : book())}
              disabled={!ready || booking}
              service="taxi"
              textStyle={s.txBookText}
            />
          </View>
        ) : null}
      </View>

      {searching ? (
        <View style={[s.txPage, { paddingTop: insets.top, backgroundColor: colors.bg }]}>
          <View style={s.txPageHeader}>
            <Press feel onPress={() => setSearching(false)} accessibilityLabel="Back" style={s.txIconBtn}>
              <ArrowLeft size={22} color={colors.text} />
            </Press>
            <Text style={s.txPageTitle}>Drop</Text>
          </View>
          <View style={[s.txRouteCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <Press
              feel
              onPress={() => setPicking('pickup')}
              accessibilityLabel={`Pickup ${pickupLabel}. Tap to change`}
              style={s.txRouteRow}
            >
              <View style={[s.routeDot, { backgroundColor: colors.success }]} />
              <Text style={s.txRouteText} numberOfLines={1}>
                {pickupLabel}
              </Text>
            </Press>
            <View style={[s.txDivider, { backgroundColor: colors.border }]} />
            <View style={s.txRouteRow}>
              <View style={[s.routeDot, { backgroundColor: colors.danger }]} />
              <TextInput
                value={dropText}
                onChangeText={t => {
                  setDropText(t);
                  if (drop && t.trim() !== drop.text) setDrop(null);
                }}
                autoFocus
                placeholder="Drop location"
                placeholderTextColor={colors.muted}
                accessibilityLabel="Drop location"
                returnKeyType="search"
                style={s.txInput}
              />
              {dropText ? (
                <Press
                  onPress={() => {
                    setDropText('');
                    setSuggest([]);
                  }}
                  accessibilityLabel="Clear destination"
                  style={s.txIconBtn}
                >
                  <X size={18} color={colors.textSecondary} />
                </Press>
              ) : null}
            </View>
          </View>
          <View style={s.txPills}>
            <Press
              feel
              onPress={() => {
                setSearching(false);
                setPicking('drop');
              }}
              accessibilityLabel="Select destination on the map"
              style={[s.txPill, { borderColor: colors.border }]}
            >
              <MapPin size={18} color={colors.text} />
              <Text style={s.txPillText}>Select on map</Text>
            </Press>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[s.txList, { paddingBottom: insets.bottom + 16 }]}
          >
            {suggest.length > 0 ? (
              suggest.map((p, i) => (
                <Press
                  key={p.id}
                  feel
                  onPress={() => chooseDrop({ lat: p.lat, lng: p.lng, text: p.title })}
                  accessibilityLabel={p.text}
                  style={[s.txSuggest, i > 0 && { borderTopWidth: 1, borderTopColor: colors.border, borderStyle: 'dashed' }]}
                >
                  <MapPin size={20} color={colors.textSecondary} />
                  <Text style={s.txSuggestText} numberOfLines={2}>
                    {p.text}
                  </Text>
                </Press>
              ))
            ) : (
              <PlaceList places={places} onPick={p => chooseDrop({ lat: p.lat, lng: p.lng, text: p.text })} />
            )}
          </ScrollView>
        </View>
      ) : null}

      <BottomSheet visible={confirming === 'when' && !!chosen} onClose={() => setConfirming(false)} title="Pickup time">
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 14 }}>
          <Press feel onPress={() => { setWhen(null); setConfirming(false); }} accessibilityRole="radio" accessibilityState={{ checked: !when }} style={[s.whenNow, !when && { borderColor: colors.text }]}>
            <Text style={s.rpText}>Pick me up now</Text>
            <View style={[s.cfRadio, { borderColor: !when ? colors.text : colors.border }]}>{!when ? <View style={[s.cfRadioDot, { backgroundColor: colors.text }]} /> : null}</View>
          </Press>
          <Text style={s.whenHint}>Or book for later. We start finding your driver a few minutes before the time.</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {[0, 1, 2, 3, 4, 5, 6].map(d => (
              <Press key={d} feel onPress={() => setWhenDay(d)} accessibilityRole="button" accessibilityState={{ selected: whenDay === d }} style={[s.whenChip, whenDay === d && { backgroundColor: colors.text }]}>
                <Text style={[s.whenChipText, whenDay === d && { color: colors.bg }]}>{dayLabel(d)}</Text>
              </Press>
            ))}
          </ScrollView>
          <View style={s.whenGrid}>
            {timeSlots(whenDay).map(t => (
              <Press key={t} feel onPress={() => { setWhen(t); setConfirming(false); }} accessibilityRole="button" accessibilityState={{ selected: when === t }} style={[s.whenChip, when === t && { backgroundColor: colors.text }]}>
                <Text style={[s.whenChipText, when === t && { color: colors.bg }]}>{new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })}</Text>
              </Press>
            ))}
            {!timeSlots(whenDay).length ? <Text style={s.whenHint}>No times left today. Choose another day.</Text> : null}
          </View>
        </View>
      </BottomSheet>
      <BottomSheet visible={confirming === 'pay' && !!chosen} onClose={() => setConfirming(false)} title="Payments">
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 16 }}>
          <View style={s.cfTotal}>
            <Text style={s.cfTotalLabel}>Total fare</Text>
            <Text style={s.cfTotalValue}>{formatINR(coupon.applied ? coupon.applied.total : fare)}</Text>
          </View>
          <Text style={s.cfVehicleSub}>Pay your captain in cash, from your wallet, or online (UPI / card) after the ride.</Text>
            <View>
              <Text style={s.cfHead}>Payment method</Text>
              <View style={s.cfBox} accessibilityRole="radiogroup">
                {payMethods.map((m, i) => {
                  const on = method === m;
                  const short = m === 'wallet' && balance < fare;
                  const Icon = m === 'wallet' ? WalletIcon : m === 'online' ? CreditCard : Banknote;
                  return (
                    <Press
                      key={m}
                      feel
                      disabled={short}
                      onPress={() => setMethod(m)}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: on, disabled: short }}
                      style={[s.cfPayRow, i > 0 && { borderTopWidth: 1, borderTopColor: colors.border }, short && { opacity: 0.5 }]}
                    >
                      <Icon size={20} color={colors.text} />
                      <Text style={s.cfPayText}>{m === 'wallet' ? `Wallet ${formatINR(balance)}${short ? ' (not enough)' : ''}` : m === 'online' ? 'UPI / Card (pay after the ride)' : 'Cash'}</Text>
                      <View style={[s.cfRadio, { borderColor: on ? colors.text : colors.border }]}>{on ? <View style={[s.cfRadioDot, { backgroundColor: colors.text }]} /> : null}</View>
                    </Press>
                  );
                })}
              </View>
            </View>
          <GoldButton title="Done" onPress={() => setConfirming(false)} service="taxi" textStyle={s.txBookText} />
        </View>
      </BottomSheet>
      <BottomSheet visible={confirming === 'offers' && !!chosen} onClose={() => setConfirming(false)} title="Offers">
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 16 }}>
      <View>
        <Text style={s.cfHead}>Coupon</Text>
        {coupon.applied ? (
          <View style={[s.cfBox, s.cfApplied]}>
            <Tag size={18} color={colors.success} />
            <Text style={[s.cfPayText, { color: colors.success }]}>{coupon.applied.code} applied, you save {formatINR(fare - coupon.applied.total)}</Text>
            <Press feel onPress={() => { setCoupon({ checking: false, error: '', applied: null }); setCouponText(''); }} accessibilityLabel="Remove coupon" style={s.txIconBtn}>
              <X size={18} color={colors.textSecondary} />
            </Press>
          </View>
        ) : (
          <View style={s.cfBox}>
            <View style={s.cfCouponRow}>
              <Field
                label="Coupon code"
                placeholder="Enter coupon code"
                value={couponText}
                onChangeText={t => { setCouponText(t.toUpperCase()); if (coupon.error) setCoupon(c => ({ ...c, error: '' })); }}
                autoCapitalize="characters"
                autoCorrect={false}
                left={<PaperInput.Icon icon={() => <Tag size={18} color={colors.textSecondary} />} />}
                containerStyle={{ flex: 1, marginTop: 0, marginRight: 8 }}
              />
              <Press feel onPress={applyCoupon} disabled={!couponText.trim() || coupon.checking} accessibilityRole="button" style={[s.cfApplyBtn, (!couponText.trim() || coupon.checking) && { opacity: 0.4 }]}>
                {coupon.checking ? <ActivityIndicator size="small" color={colors.onPrimary} /> : <Text style={s.cfApplyText}>Apply</Text>}
              </Press>
            </View>
          </View>
        )}
        {coupon.error ? <Text style={s.cfError}>{coupon.error}</Text> : null}
      </View>
          <GoldButton title="Done" onPress={() => setConfirming(false)} service="taxi" textStyle={s.txBookText} />
        </View>
      </BottomSheet>

      <LocationPicker
        visible={!!picking}
        title={picking === 'pickup' ? 'Pickup location' : picking === 'stop' ? 'Add a stop' : 'Drop location'}
        confirmLabel={picking === 'pickup' ? 'Confirm pickup' : picking === 'stop' ? 'Confirm stop' : 'Confirm drop'}
        initial={picking === 'pickup' ? pickup || undefined : drop || undefined}
        onPick={picked}
        onClose={() => setPicking(null)}
      />
      <RidePriceSheet visible={pricing && !!priceRange} onClose={() => setPricing(false)} range={priceRange} vehicleName={chosen?.name} verb={when ? 'Schedule' : 'Book'} booking={booking} onBook={p => book(p)} />
    </View>
  );
}
const makeStyles = colors => StyleSheet.create({
  dropChipsRow: { gap: 8, paddingTop: 14 },
  dropChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dropChipText: { fontSize: 12, fontWeight: '600', color: colors.text },
  hero: {
    height: 112,
    borderRadius: radius.md,
    overflow: 'hidden',
    padding: 14,
    justifyContent: 'center',
    backgroundColor: '#1B6B2F',
  },
  heroTitle: { color: '#fff', fontSize: 20, fontWeight: '700', width: '62%' },
  heroSub: { color: '#E8F5EC', fontSize: 12, marginTop: 4 },
  h: {
    fontSize: 18,
    fontWeight: '600',
    color: colors.text,
    marginTop: 16,
    marginBottom: 10,
  },
  empty: { color: colors.muted, textAlign: 'center', paddingVertical: 24 },
  catCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  catText: {
    fontSize: 11,
    color: colors.text,
    textAlign: 'center',
    marginTop: 6,
  },
  catRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 14,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  page: { paddingHorizontal: 16 },
  chipRow: { gap: 8, paddingTop: 12, paddingRight: 16 },
  chip: { height: 36, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  prod: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    overflow: 'hidden',
    ...shadow,
  },
  prodName: { fontSize: 12, fontWeight: '500', color: colors.text },
  muted: { fontSize: 12, color: colors.textSecondary },
  dotBox: { width: 18, alignItems: 'center', justifyContent: 'center' },
  routeDot: { width: 12, height: 12, borderRadius: 6 },
  connector: { position: 'absolute', left: 22, top: 28, height: 53, width: 2, borderRadius: 1 },
  rateRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  price: { fontSize: 13, fontWeight: '600', color: colors.text },
  svc: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    overflow: 'hidden',
    marginBottom: 12,
    ...shadow,
  },
  bookBtn: {
    backgroundColor: colors.purple,
    borderRadius: radius.pill,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  bookText: { color: colors.onPrimary, fontWeight: '600', fontSize: 13 },
  routeBox: {
    position: 'absolute',
    top: 12,
    left: 16,
    right: 16,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 6,
    ...shadow,
  },
  routeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 44,
  },
  routeText: { fontSize: 15, fontWeight: '600', color: colors.text },
  routeInput: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
    paddingVertical: 0,
  },
  routeDivider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 4,
    marginLeft: 30,
  },
  mapWrap: { width: '100%', zIndex: 2 },
  map: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  pin: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 3,
    borderColor: '#fff',
  },
  carDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  change: { fontSize: 11, color: colors.primary, fontWeight: '600' },
  mapBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  txRound: {
    position: 'absolute',
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow,
  },
  txBack: { left: 16 },
  txLocate: { right: 16 },
  txSheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    ...shadow,
  },
  txHandle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginTop: 8 },
  txBody: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 },
  txAddStop: { position: 'absolute', right: 80, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.surface, ...shadow },
  txAddStopText: { fontSize: 15, fontWeight: '600', color: colors.text },
  txTrip: { position: 'absolute', alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: radius.md, backgroundColor: colors.surface, alignItems: 'center', ...shadow },
  txTripKm: { fontSize: 16, fontWeight: '700', color: colors.text },
  txTripMin: { fontSize: 12, fontWeight: '500', color: colors.textSecondary },
  txLocating: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    ...shadow,
  },
  txLocatingText: { fontSize: 12, fontWeight: '500', color: colors.text },
  txSearchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
    borderRadius: radius.lg,
    borderWidth: 1,
    backgroundColor: colors.surface,
    ...shadow,
  },
  txGlow: { position: 'absolute', left: '16%', right: '16%', bottom: 0, height: 3, borderRadius: 2 },
  txChip: {
    position: 'absolute',
    left: 16,
    right: 72,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    ...shadow,
  },
  txChipText: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
  txSearchText: { fontSize: 14, fontWeight: '500', color: colors.text },
  txPickupRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingHorizontal: 4, marginTop: 4 },
  txPickupText: { flex: 1, fontSize: 12, fontWeight: '400', color: colors.textSecondary },
  txLink: { fontSize: 12, fontWeight: '500' },
  txPlaces: { marginTop: 4 },
  txHint: { fontSize: 13, fontWeight: '400', color: colors.textSecondary, marginTop: 8 },
  txBlock: { paddingVertical: 4 },
  txBlockBtn: { marginTop: 10 },
  txSkeletons: { gap: 8 },
  txFooter: { paddingHorizontal: 16, paddingTop: 4, gap: 6, borderTopWidth: 1 },
  txBookText: { fontSize: 15, fontWeight: '500' },
  txPayRow: { flexDirection: 'row', gap: 10 },
  txPay: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1.5,
  },
  txPayOff: { opacity: 0.45 },
  txPayText: { fontSize: 13, fontWeight: '500', color: colors.text },
  rpRow: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderBottomWidth: 1, marginBottom: 2 },
  whenRow: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, borderTopWidth: 1 },
  whenNow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg },
  whenHint: { fontSize: 13, color: colors.textSecondary },
  whenGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  whenChip: { minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  whenChipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  rpHalf: { flex: 1, minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 },
  rpText: { flex: 1, fontSize: 15, fontWeight: '500', color: colors.text },
  rpDivider: { width: 1, height: 28 },
  cfRoute: { flexDirection: 'row', gap: 14, padding: 16, borderRadius: radius.lg, backgroundColor: colors.surface, ...shadow },
  cfDots: { alignItems: 'center', paddingVertical: 6 },
  cfLine: { width: 2, flex: 1, marginVertical: 4 },
  cfLabel: { fontSize: 12, color: colors.textSecondary },
  cfPlace: { fontSize: 15, fontWeight: '600', color: colors.text, marginTop: 2 },
  cfVehicle: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.lg, backgroundColor: colors.surface, ...shadow },
  cfVehicleName: { fontSize: 18, fontWeight: '700', color: colors.text },
  cfVehicleSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  cfVehicleFare: { fontSize: 22, fontWeight: '700', color: colors.text },
  cfHead: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 8 },
  cfBox: { borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, overflow: 'hidden' },
  cfApplied: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, minHeight: 52, borderColor: colors.success },
  cfPayRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 14 },
  cfPayText: { flex: 1, fontSize: 15, fontWeight: '500', color: colors.text },
  cfRadio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  cfRadioDot: { width: 10, height: 10, borderRadius: 5 },
  cfCouponRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 8, minHeight: 56 },
  cfCouponInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 10 },
  cfApplyBtn: { minWidth: 72, minHeight: 40, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: colors.text, alignItems: 'center', justifyContent: 'center' },
  cfApplyText: { fontSize: 14, fontWeight: '600', color: colors.bg },
  cfError: { fontSize: 12, color: colors.danger, marginTop: 6 },
  cfFooter: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1, gap: 10, backgroundColor: colors.bg },
  cfTotal: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cfTotalLabel: { fontSize: 15, color: colors.textSecondary },
  cfTotalValue: { fontSize: 22, fontWeight: '700', color: colors.text },
  txPage: { ...StyleSheet.absoluteFill, zIndex: 10 },
  txPageHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 56 },
  txIconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  txPageTitle: { fontSize: 18, fontWeight: '500', color: colors.text },
  txRouteCard: { marginHorizontal: 16, marginTop: 4, borderRadius: radius.lg, borderWidth: 1, paddingLeft: 16, paddingRight: 4 },
  txRouteRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52 },
  txRouteText: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
  txInput: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text, paddingVertical: 0, minHeight: 52 },
  txDivider: { height: 1, marginLeft: 26 },
  txPills: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  txPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  txPillText: { fontSize: 13, fontWeight: '500', color: colors.text },
  txList: { paddingHorizontal: 16 },
  txSuggest: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingVertical: 8 },
  txSuggestText: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
  suggest: { borderTopWidth: 1, borderTopColor: colors.border },
  suggestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 46,
  },
  suggestText: { fontSize: 12, color: colors.text, flex: 1 },
  panel: { paddingHorizontal: 16, zIndex: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  inlineText: { fontSize: 12, color: colors.danger, flex: 1 },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 8,
  },
  reason: { fontSize: 12, fontWeight: '400', color: colors.muted, textAlign: 'center' },
  closedNote: { fontSize: 12, color: colors.danger, marginBottom: 4 },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  tab: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  tabText: { fontSize: 13, fontWeight: '600', color: colors.text },
  mrp: {
    fontSize: 11,
    color: colors.muted,
    textDecorationLine: 'line-through',
  },
  rideRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  rideCard: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
    paddingVertical: 12,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  rideOn: { borderColor: colors.blueBright, backgroundColor: colors.blueBright + '1A' },
});
