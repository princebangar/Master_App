import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ChipRail from '../components/ChipRail';
import { Animated, Easing, PanResponder } from 'react-native';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  Linking,
  Share,
  useWindowDimensions,
} from 'react-native';
import MapView, { Circle, Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import { useIsFocused, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Check,
  Phone,
  MessageCircle,
  Star,
  MapPin,
  Package,
  Car,
  Wrench,
  UtensilsCrossed,
  ShoppingBasket,
  ChevronRight,
  HelpCircle,
  XCircle,
  Navigation,
  Share2,
  LayoutGrid,
  Clock,
  Receipt,
  Wallet,
  Hash,
  Info,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  TrendingUp,
  ArrowRight,
  Calendar,
  Route,
  CheckCircle2,
  Timer,
  House,
} from 'lucide-react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useTheme, useThemedStyles, useVertical, radius, shadow } from '../theme';
import { goToTab } from '../navigation/ref';
import { requestService, useFocusedService } from '../navigation/activeService';
import { ProgressiveList } from '../components/Later';
import { useBottomSpace } from '../utils/safeArea';
import AppRefreshControl from '../components/AppRefreshControl';
import { usePullRefresh } from '../hooks/usePullRefresh';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import LiveMap, { decodePolyline } from '../components/LiveMap';
import LocationAge from '../components/LocationAge';
import { takenAt } from '../utils/locationAge';
import { DriverMarker, LabelPin, VehicleImage } from '../components/RidesHome';
import { useMapStyle, ROUTE_LINE, ROUTE_EDGE } from '../theme/mapStyle';
import { useRideMap } from '../hooks/useRideMap';
import { tripPadding } from '../utils/mapFit';
import { ScreenHeader, GoldButton } from '../components/Common';
import PageHeader from '../components/PageHeader';
import {
  Skeleton,
  EmptyState,
  ErrorState,
  useDialog,
  useToast,
} from '../components/Kit';
import { Section, paymentLabel } from '../components/Checkout';
import { orderRoute, getMenu, cancelQuote } from '../api/commerce';
import { useAsync } from '../hooks/useAsync';
import { shareRide, listCancelReasons, createRidePayment, verifyRidePayment, switchRideVehicle, dismissRideAlternatives, listRideBids, acceptRideBid, rejectRideBid } from '../api/taxi';
import { openRazorpay } from '../utils/payOnline';
import { useAuth } from '../navigation/AuthContext';
import { whenLabel } from '../utils/schedule';
import CancelReasonSheet from '../components/CancelReasonSheet';
import OrderReturns from '../components/OrderReturns';
import { useRideChatUnread } from '../hooks/useRideChatUnread';
import { join as joinRoom, on as onRealtime } from '../api/realtime';
import { haptic } from '../utils/haptics';
import { formatAddress } from '../navigation/AddressContext';
import {
  useOrders,
  STAGES,
  isFinished,
  canCancel,
} from '../navigation/OrdersContext';
import { useCart, lineId } from '../navigation/CartContext';
import { useWallet } from '../navigation/WalletContext';
import { durationLabel } from '../utils/duration';
const TYPE_ICON = {
  food: UtensilsCrossed,
  grocery: ShoppingBasket,
  service: Wrench,
  ride: Car,
};
const when = ts =>
  new Date(ts).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
const statusColor = (o, colors) =>
  o.status === 'cancelled'
    ? colors.danger
    : o.status === 'completed'
    ? colors.green
    : colors.primary;
/** Who cancelled a food / grocery order and why, as a lead-in to the refund line ("Cancelled by the restaurant: Item out of stock. "). */
const cancelNote = o => {
  const who = { restaurant: o.type === 'grocery' ? 'the store' : 'the restaurant', admin: 'support', user: 'you' }[o.cancelledBy];
  if (!who && !o.cancelReason) return '';
  const why = o.cancelReason && !/^[a-z_]+$/.test(o.cancelReason) && !/^cancelled by/i.test(o.cancelReason) ? `: ${String(o.cancelReason).replace(/[.\s]+$/, '')}` : '';
  return `${who ? `Cancelled by ${who}` : 'Cancelled'}${why}. `;
};

/** Food / grocery only: the rider has marked "reached" at the door, so there is no travel time left to show. */
const riderAtDoor = o => (o.type === 'food' || o.type === 'grocery') && o.status === 'active' && o.serverStatus === 'reached_drop';
/** A bulk order still waiting for the store's yes: nothing is prepared and no rider is sent until the store answers. */
const bulkWaiting = o => o.status === 'active' && o.bulk?.approval === 'pending' && o.serverStatus === 'created';
const bulkWaitNote = o => {
  const by = o.bulk?.deadline ? new Date(o.bulk.deadline).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
  return `This is a bulk order, so the store confirms it first${by ? ` (it answers by ${by})` : ''}. If it cannot, the order is cancelled and you are refunded.`;
};
const statusText = o =>
  bulkWaiting(o)
    ? 'Awaiting store'
    : riderAtDoor(o)
    ? 'Rider has arrived'
    : o.scheduled && o.status === 'active'
    ? `Scheduled · ${whenLabel(o.scheduledFor)}`
    : o.status === 'cancelled'
    ? 'Cancelled'
    : o.status === 'completed'
    ? STAGES[o.type][STAGES[o.type].length - 1]
    : STAGES[o.type][o.stage] ?? STAGES[o.type][0];
const nounOf = o =>
  o.type === 'ride' ? 'ride' : o.type === 'service' ? 'booking' : 'order';
const cashLabel = o =>
  o.payment === 'cod' &&
  (o.status === 'completed' || o.type === 'ride' || o.type === 'service')
    ? 'Cash'
    : paymentLabel(o.payment);
const payStatus = o => {
  if (o.status === 'cancelled' && o.refund?.status === 'processed') return `Refunded ₹${o.refund.amount}`; // taken, then given back: never plain "Paid" or "Not charged"
  if (o.paid) return 'Paid';
  if (o.status === 'cancelled') return 'Not charged';
  if (o.status === 'completed') return 'Paid in cash';
  return o.type === 'ride' || o.type === 'service'
    ? 'Pay in cash'
    : 'Pay on delivery';
};
const KIND_LABEL = { food: 'Food', grocery: 'Dailyneeds', service: 'Service', ride: 'Ride' };
const itemCount = o => (o.items ?? []).reduce((n, i) => n + (Number(i.qty) || 0), 0);
/** A product / dish picture; an item with no picture shows a tinted tile with the kind's icon instead of an empty grey box. */
function ItemThumb({ uri, type, style }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const Icon = type === 'food' ? UtensilsCrossed : ShoppingBasket;
  return uri ? (
    <NetImage uri={uri} style={style} />
  ) : (
    <View style={[style, s.thumbNone]}>
      <Icon size={18} color={colors.primary} />
    </View>
  );
}
function OrderCard({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const Icon = TYPE_ICON[o.type] ?? Package;
  const tone = statusColor(o, colors);
  const items = o.items ?? [];
  const done = isFinished(o);
  const n = itemCount(o);
  const shown = items.slice(0, 3);
  return (
    <Press
      style={s.oCard}
      accessibilityRole="button"
      accessibilityLabel={`${o.title}, ${statusText(o)}, ${o.bill.total} rupees`}
      onPress={() =>
        nav.navigate(done ? 'OrderDetail' : 'OrderTracking', {
          id: o.id,
          type: o.type,
        })
      }
    >
      <View style={s.oHead}>
        <View style={s.oKind}>
          <Icon size={12} color={colors.textSecondary} />
          <Text style={s.oKindText}>{KIND_LABEL[o.type] ?? 'Order'}</Text>
        </View>
        <View style={[s.oPill, { backgroundColor: tone + '1A' }]}>
          <View style={[s.oPillDot, { backgroundColor: tone }]} />
          <Text style={[s.oPillText, { color: tone }]} numberOfLines={1}>
            {statusText(o)}
          </Text>
        </View>
      </View>
      <View style={s.oTop}>
        {o.type === 'ride' || shown.length === 0 ? (
          <View style={[s.oThumb, s.oThumbIcon]}>
            <Icon size={22} color={colors.primary} />
          </View>
        ) : (
          <View style={s.oStack}>
            {shown.map((i, idx) => (
              <ItemThumb key={i.id} uri={i.image} type={o.type} style={[s.oThumb, idx > 0 && { marginLeft: -18 }, { zIndex: 5 - idx }]} />
            ))}
            {items.length > shown.length ? (
              <View style={[s.oThumb, s.oMore, { marginLeft: -18 }]}>
                <Text style={s.oMoreText}>{`+${items.length - shown.length}`}</Text>
              </View>
            ) : null}
          </View>
        )}
        <View style={s.oMid}>
          <Text style={s.oTitle} numberOfLines={1}>
            {o.title}
          </Text>
          <Text style={s.oItems} numberOfLines={2}>
            {o.type === 'ride'
              ? `To ${o.extra?.drop ?? 'your drop point'}`
              : items.map(i => `${i.qty}× ${i.name}`).join(', ')}
          </Text>
        </View>
      </View>
      <View style={s.oDivider} />
      <View style={s.oBottom}>
        <View style={{ flex: 1 }}>
          <Text style={s.oWhen}>{when(o.createdAt)}</Text>
          <Text style={s.oTotal}>
            ₹{o.bill.total}
            {n > 0 ? <Text style={s.oWhen}>{`  ·  ${n} ${n === 1 ? 'item' : 'items'}`}</Text> : null}
          </Text>
        </View>
        <View style={[s.oCta, !done && { backgroundColor: colors.primary }]}>
          <Text style={[s.oCtaText, !done && { color: colors.onPrimary }]}>{done ? 'View details' : 'Track order'}</Text>
          <ChevronRight size={14} color={done ? colors.primary : colors.onPrimary} />
        </View>
      </View>
    </Press>
  );
}

// the first part of an address that reads like a place name (a house number such as "17/C" or "590" is skipped)
const shortPlace = a => {
  const parts = String(a || '').split(',').map(x => x.trim()).filter(Boolean);
  return parts.find(x => /[A-Za-z]{3,}/.test(x)) || parts[0] || '';
};
/** One past or current ride in the Bookings list: the ride's picture, when, from -> to, the fare and a status chip. */
function RideRow({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const tone = statusColor(o, colors);
  return (
    <Press
      style={s.rideRow}
      accessibilityLabel={`${o.title}, ${statusText(o)}, ${o.bill.total} rupees`}
      onPress={() => nav.navigate(isFinished(o) ? 'OrderDetail' : 'OrderTracking', { id: o.id, type: o.type })}
    >
      <View style={s.rideImg}>
        {o.vehicleImage ? (
          <NetImage uri={o.vehicleImage} resizeMode="contain" style={{ width: 64, height: 42, backgroundColor: 'transparent' }} />
        ) : (
          <Car size={26} color={colors.textSecondary} />
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.rideWhen}>{o.scheduled && o.status === 'active' ? `Pickup ${whenLabel(o.scheduledFor)}` : when(o.createdAt)}</Text>
        <Text style={s.rideRoute} numberOfLines={2}>
          {shortPlace(o.extra?.pickup) || 'Pickup'} → {shortPlace(o.extra?.drop) || 'Drop'}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 4 }}>
        <Text style={s.rideFare}>₹{o.bill.total}</Text>
        <Text style={[s.rideStatus, { color: tone }]}>{o.scheduled && o.status === 'active' ? 'Scheduled' : statusText(o)}</Text>
      </View>
    </Press>
  );
}
const RIDE_FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'active', label: 'Active', test: o => o.status === 'active' },
  { id: 'completed', label: 'Completed', test: o => o.status === 'completed' },
  { id: 'cancelled', label: 'Cancelled', test: o => o.status === 'cancelled' },
];
const KIND_FILTERS = [
  { id: 'all', label: 'All', icon: LayoutGrid, test: () => true },
  { id: 'food', label: 'Food', icon: UtensilsCrossed, test: o => o.type === 'food' },
  { id: 'grocery', label: 'Dailyneeds', icon: ShoppingBasket, test: o => o.type === 'grocery' },
];
const STATUS_FILTERS = [
  { id: 'all', label: 'All status', icon: Receipt, test: () => true },
  { id: 'active', label: 'Active', icon: Clock, test: o => o.status === 'active' },
  { id: 'completed', label: 'Completed', icon: Check, test: o => o.status === 'completed' },
  { id: 'cancelled', label: 'Cancelled', icon: XCircle, test: o => o.status === 'cancelled' },
];
function FilterChip({ f, on, count, onPress, solid }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const Icon = f.icon;
  const ink = on ? colors.onPrimary : colors.textSecondary;
  return (
    <Press
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={`${f.label}, ${count}`}
      style={[s.fChip, solid && s.fChipSm, on && s.fChipOn]}
    >
      {Icon ? <Icon size={14} color={ink} /> : null}
      <Text style={[s.fChipText, on && { color: colors.onPrimary }]}>{f.label}</Text>
      <View style={[s.fCount, on && s.fCountOn]}>
        <Text style={[s.fCountText, on && { color: colors.onPrimary }]}>{count}</Text>
      </View>
    </Press>
  );
}
/** Body of the Orders tab: filter by what was ordered (Food / Dailyneeds) and by status. */
export function OrdersList({ only }) {
  const { tabTop } = useBottomSpace();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { orders, loading, loaded, error, refresh } = useOrders();
  const nav = useNavigation();
  const pull = usePullRefresh(() => [refresh()]);
  // no All / Food / Dailyneeds filter: the list is the one of the service the customer is in (Food, Dailyneeds); Rides has its own Bookings tab
  const service = useFocusedService();
  const kind = service === 'grocery' ? 'grocery' : service === 'food' ? 'food' : 'all';
  const [status, setStatus] = useState('all');
  const [rideTab, setRideTab] = useState('all');
  const rides = only === 'ride';
  const rideTest = RIDE_FILTERS.find(f => f.id === rideTab).test;
  const kindTest = KIND_FILTERS.find(f => f.id === kind).test;
  const statusTest = STATUS_FILTERS.find(f => f.id === status).test;
  const pool = orders.filter(o => !only || o.type === only);
  const ofKind = pool.filter(kindTest);
  const list = rides
    ? orders.filter(o => o.type === 'ride' && rideTest(o))
    : ofKind.filter(statusTest);
  return (
    <View style={{ flex: 1 }}>
      {rides ? (
        <View style={s.tabs}>
          {RIDE_FILTERS.map(f => (
            <Press
              key={f.id}
              onPress={() => setRideTab(f.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: rideTab === f.id }}
              style={[s.tabBtn, rideTab === f.id && s.tabOn]}
            >
              <Text style={[s.tabText, rideTab === f.id && { color: colors.onPrimary }]}>{f.label}</Text>
            </Press>
          ))}
        </View>
      ) : (
        <View style={s.filters}>
          <ChipRail activeKey={status} hintKey="orders-status" contentContainerStyle={s.filterRow}>
            {STATUS_FILTERS.map(f => (
              <FilterChip key={f.id} f={f} solid on={status === f.id} count={ofKind.filter(f.test).length} onPress={() => setStatus(f.id)} />
            ))}
          </ChipRail>
        </View>
      )}
      <ScrollView
        refreshControl={
          <AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: tabTop + 56 }}
      >
        {loading && !loaded && orders.length === 0 ? (
          <View
            accessibilityLabel="Loading your orders"
            style={{ gap: 10, marginTop: 10 }}
          >
            {[0, 1, 2].map(i => (
              <Skeleton key={i} height={84} />
            ))}
          </View>
        ) : error && orders.length === 0 ? (
          <ErrorState
            title="Could not load your orders"
            body={error}
            onAction={refresh}
          />
        ) : list.length === 0 ? (
          <View style={s.empty}>
            <View style={s.emptyHalo}>
              <Package size={44} color={colors.primary} />
            </View>
            <Text style={s.h}>
              {rides
                ? (rideTab === 'all' ? 'No rides yet' : `No ${rideTab} rides`)
                : status === 'all'
                ? `No ${kind === 'all' ? '' : KIND_FILTERS.find(f => f.id === kind).label + ' '}orders yet`.replace(/\s+/g, ' ')
                : `No ${STATUS_FILTERS.find(f => f.id === status).label.toLowerCase()} ${kind === 'all' ? '' : KIND_FILTERS.find(f => f.id === kind).label + ' '}orders`.replace(/\s+/g, ' ')}
            </Text>
            <Text style={s.muted}>{rides ? 'Your rides show up here.' : 'Your orders and bookings show up here.'}</Text>
            <GoldButton
              title={rides ? 'Book a ride' : 'Order Now'}
              onPress={() => (rides ? nav.navigate('Taxi') : nav.navigate('Food'))}
              style={{ alignSelf: 'stretch', marginTop: 20 }}
            />
          </View>
        ) : (
          // a long history is drawn a few cards at a time, so opening the tab never freezes on 40+ cards at once
          // the key starts the count again for another list (service or filter), or all of it would be built in one frame
          <ProgressiveList key={rides ? rideTab : `${kind}-${status}`} items={list} start={6} step={2} ms={60} trimOnBlur render={o => (rides ? <RideRow key={`${o.type}-${o.id}`} o={o} /> : <OrderCard key={`${o.type}-${o.id}`} o={o} />)} />
        )}
      </ScrollView>
    </View>
  );
}
/**
 * The courier's position and the road to the next stop while a delivery is live. The position moves as the server pushes it (live
 * connection); the road and the arrival time are asked from the API, every 30 s with the live connection and every 10 s without it.
 */
function useLiveRoute(o) {
  const { live: socketLive } = useOrders();
  const [r, setR] = useState({ rider: null, polyline: '', eta: null, distanceKm: null, leg: '' });
  const live =
    !!o &&
    o.status === 'active' &&
    (o.type === 'food' || o.type === 'grocery');
  const hasRider = !!o?.partner;
  const id = o?.id;
  const vertical = o?.vertical;
  const focused = useIsFocused(); // a screen opened on top of this one must not keep polling underneath
  useEffect(() => {
    if (!live || !focused) return undefined;
    let alive = true;
    const pull = async () => {
      try {
        const d = await orderRoute(vertical, id);
        if (alive) {
          // `preview`: no rider yet, the server only drew the planned road from the restaurant to the customer
          setR({
            riderAt: d?.preview ? null : takenAt(d?.riderAgeSeconds),
            rider: d?.preview ? null : d?.origin || null,
            polyline: d?.polyline || '',
            eta: d?.preview ? null : d?.durationMins ? Math.round(d.durationMins) : null,
            distanceKm: !d?.preview && Number.isFinite(Number(d?.distanceKm)) && d?.distanceKm != null ? Number(d.distanceKm) : null,
            leg: d?.target || '',
          });
        }
      } catch (_) {
        /* keep the last position */
      }
    };
    pull();
    const t = setInterval(pull, socketLive ? 30000 : 10000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [live, id, vertical, focused, socketLive]);
  // the rider's pings, straight from the server
  useEffect(() => {
    if (!live || !hasRider || !focused) return undefined;
    const leave = joinRoom('order', id);
    const off = onRealtime('location-update', p => {
      if (String(p?.orderMongoId || p?.orderId) !== String(id)) return;
      const lat = Number(p.lat);
      const lng = Number(p.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng)) setR(cur => ({ ...cur, rider: { lat, lng }, riderAt: Date.now() }));
    });
    return () => {
      off();
      leave();
    };
  }, [live, hasRider, id, focused]);
  return useMemo(() => r, [r]);
}

/** The driver's position on a ride, pushed by the server while the ride is on. null until the first ping (the map then uses the last saved position). */
function useRideDriver(o) {
  const [loc, setLoc] = useState(null);
  const active = !!o && o.type === 'ride' && o.status === 'active';
  const id = o?.id;
  const focused = useIsFocused();
  useEffect(() => {
    if (!active || !focused) return undefined;
    const leave = joinRoom('ride', id);
    const off = onRealtime('ride:driver-location:updated', p => {
      if (String(p?.rideId) !== String(id)) return;
      const c = Array.isArray(p.coordinates) ? p.coordinates : p.coordinates?.coordinates;
      const lng = Number(c?.[0]);
      const lat = Number(c?.[1]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) setLoc({ lat, lng, at: Date.now() });
    });
    return () => {
      off();
      leave();
    };
  }, [active, id, focused]);
  return loc;
}
function Timeline({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const steps = STAGES[o.type];
  const stage = o.status === 'completed' ? steps.length : o.stage;
  return (
    <View style={s.panel}>
      {steps.map((label, i) => {
        const done = i <= stage || o.status === 'completed';
        const last = i === steps.length - 1;
        const now = o.status === 'active' && i === stage;
        return (
          <View key={label} style={{ flexDirection: 'row' }}>
            <View style={{ alignItems: 'center', width: 28 }}>
              <View style={[s.dot, done && s.dotOn, now && s.dotNow]}>
                {done && <Check size={12} color={colors.onPrimary} strokeWidth={3} />}
              </View>
              {!last && <View style={[s.bar, i < stage && s.barOn]} />}
            </View>
            <Text
              style={[
                s.stepLabel,
                done && { color: colors.text, fontWeight: '600' },
                now && { color: colors.primary, fontWeight: '700' },
              ]}
            >
              {label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
/** Under the map of a live delivery: how long, how far, when it should arrive, and where it is going. Only what the server has measured is shown. */
function TrackStats({ o, route, showPartner }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const toRestaurant = route.leg === 'restaurant';
  const by = route.eta && !toRestaurant ? new Date(Date.now() + route.eta * 60000).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
  const cells = riderAtDoor(o) ? [] : [
    route.eta ? { Icon: Clock, v: `${route.eta} min`, k: toRestaurant ? (o.type === 'grocery' ? 'To store' : 'To restaurant') : 'Arriving in' } : null,
    route.distanceKm != null ? { Icon: Navigation, v: `${route.distanceKm} km`, k: 'Distance left' } : null,
    by ? { Icon: Timer, v: by, k: 'Expected by' } : null,
  ].filter(Boolean);
  const addr = o.address ? formatAddress(o.address) : '';
  return (
    <View style={s.tsWrap}>
      {cells.length ? (
        <View style={s.tsRow}>
          {cells.map(c => (
            <View key={c.k} style={s.tsCell}>
              <c.Icon size={16} color={colors.primary} />
              <Text style={s.tsVal}>{c.v}</Text>
              <Text style={s.tsKey}>{c.k}</Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={s.tsWait}>
          <Clock size={16} color={colors.primary} />
          <Text style={s.tsWaitText}>{riderAtDoor(o) ? 'Your delivery partner is at your door.' : showPartner ? 'Getting the rider’s position...' : o.type === 'grocery' ? 'The road from the store to you. A delivery partner joins it once assigned.' : 'The road from the restaurant to you. A delivery partner joins it once the kitchen starts.'}</Text>
        </View>
      )}
      {addr ? (
        <View style={s.tsAddr}>
          <View style={[s.tsAddrIcon, { backgroundColor: colors.primaryLight }]}>
            <House size={16} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.tsKey}>Delivering to</Text>
            <Text style={s.tsAddrText} numberOfLines={2}>{o.address.label ? `${o.address.label} • ${addr}` : addr}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}
function PartnerCard({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  // food and grocery: the customer can message the delivery partner while the order is on its way (the server closes it after)
  const canChat = (o.type === 'food' || o.type === 'grocery') && o.status === 'active';
  const role =
    o.type === 'ride'
      ? 'Your driver'
      : o.type === 'service'
      ? 'Your professional'
      : 'Delivery partner';
  const name = o.partner.name || 'Partner';
  return (
    <View style={s.partner}>
      <View style={s.avatar}>
        <Text style={s.avatarText}>{name.slice(0, 1)}</Text>
      </View>
      <View style={{ flex: 1, marginLeft: 12 }}>
        <Text style={s.muted}>{role}</Text>
        <Text style={s.name}>{name}</Text>
        {!!o.partner.vehicle && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {!!o.partner.rating && (
              <Star size={11} color={colors.gold} fill={colors.gold} />
            )}
            <Text style={s.muted} numberOfLines={2}>
              {o.partner.rating ? `${o.partner.rating} • ` : ''}
              {o.partner.vehicle}
            </Text>
          </View>
        )}
      </View>
      {!!o.vehicleImage && (
        <NetImage
          uri={o.vehicleImage}
          resizeMode="contain"
          style={{ width: 72, height: 48, marginRight: 8, backgroundColor: 'transparent' }}
        />
      )}
      {canChat ? (
        <Press
          feel
          onPress={() => nav.navigate('RideChat', { kind: 'order', orderId: o.id, vertical: o.vertical, name, phone: o.partner.phone || '' })}
          accessibilityRole="button"
          accessibilityLabel={`Message ${name}`}
          style={[s.sheetChat, { marginRight: 8 }]}
        >
          <MessageCircle size={20} color={colors.text} />
        </Press>
      ) : null}
      {!!o.partner.phone && (
        <Press
          onPress={() => Linking.openURL(`tel:${o.partner.phone}`)}
          accessibilityRole="button"
          accessibilityLabel={`Call ${name}`}
          style={s.call}
        >
          <Phone size={18} color={colors.onPrimary} />
        </Press>
      )}
    </View>
  );
}

/** A ride's driver in the Uber / Ola way: a big avatar, name and rating, the number plate in a box, then Call and Cancel side by side. */
function RideDriverCard({ o, onCancel, cancelling }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const toast = useToast();
  const [sharing, setSharing] = useState(false);
  // One tap makes a link that follows this ride and opens the phone's share sheet (WhatsApp, SMS...). A second tap while it is being made does nothing.
  const shareRideLink = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const { url } = await shareRide(o.id);
      await Share.share({ message: `Follow my ride live: ${url}` });
    } catch (e) {
      toast.show(e?.message || 'Could not make the link. Please try again.');
    } finally {
      setSharing(false);
    }
  };
  const p = o.partner;
  const name = p?.name || 'Your driver';
  const [vehicleText, plate] = String(p?.vehicle || '').split(' · ');
  return (
    <View style={s.driverCard}>
      <View style={s.driverTop}>
        <View style={s.driverAvatar}>
          <Text style={s.driverAvatarText}>{name.slice(0, 1).toUpperCase()}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.driverName} numberOfLines={1}>{name}</Text>
          {p?.rating ? (
            <View style={s.driverRate}>
              <Star size={13} color={colors.gold} fill={colors.gold} />
              <Text style={s.driverRateText}>{Number(p.rating).toFixed(1)}</Text>
            </View>
          ) : null}
        </View>
        {o.vehicleImage ? <NetImage uri={o.vehicleImage} resizeMode="contain" style={{ width: 84, height: 54, backgroundColor: 'transparent' }} /> : null}
      </View>
      {p?.vehicle ? (
        <View style={s.plateRow}>
          <View style={s.plate}>
            <Text style={s.plateText}>{plate || vehicleText}</Text>
          </View>
          {plate && vehicleText ? <Text style={s.plateSub} numberOfLines={1}>{vehicleText}</Text> : null}
        </View>
      ) : null}
      <View style={s.driverActions}>
        {p?.phone ? (
          <Press feel onPress={() => Linking.openURL(`tel:${p.phone}`)} accessibilityRole="button" accessibilityLabel={`Call ${name}`} style={s.actionBtn}>
            <Phone size={18} color={colors.text} />
            <Text style={s.actionText}>Call driver</Text>
          </Press>
        ) : null}
        {canCancel(o) ? (
          <Press feel onPress={onCancel} disabled={cancelling} accessibilityRole="button" style={[s.actionBtn, s.actionDanger, cancelling && { opacity: 0.5 }]}>
            <XCircle size={18} color={colors.danger} />
            <Text style={[s.actionText, { color: colors.danger }]}>{cancelling ? 'Please wait...' : 'Cancel ride'}</Text>
          </Press>
        ) : null}
      </View>
      {o.status === 'active' ? (
        <Press feel onPress={shareRideLink} disabled={sharing} accessibilityRole="button" accessibilityLabel="Share ride with someone" style={[s.actionBtn, { flex: 0, marginTop: 10 }, sharing && { opacity: 0.5 }]}>
          <Share2 size={18} color={colors.text} />
          <Text style={s.actionText}>{sharing ? 'Please wait...' : 'Share ride'}</Text>
        </Press>
      ) : null}
    </View>
  );
}

/** A thin bar that keeps sliding while we look for a driver. */
function SearchBar() {
  const s = useThemedStyles(makeStyles);
  const x = useRef(new Animated.Value(0)).current;
  const [w, setW] = useState(0);
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(x, { toValue: 1, duration: 1400, easing: Easing.inOut(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [x]);
  const seg = Math.max(60, w * 0.35);
  return (
    <View style={s.searchTrack} onLayout={e => setW(e.nativeEvent.layout.width)} accessibilityRole="progressbar" accessibilityLabel="Searching for a driver">
      <Animated.View style={[s.searchSeg, { width: seg, transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [-seg, w] }) }] }]} />
    </View>
  );
}
/** A ring that keeps turning while we look for a driver. */
function SearchSpinner() {
  const s = useThemedStyles(makeStyles);
  const r = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(r, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [r]);
  return <Animated.View style={[s.spinner, { transform: [{ rotate: r.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]} />;
}
/**
 * No driver of the ride type the passenger chose can be found, but other types have one nearby: they are listed with the time and the price, and nothing changes until
 * the passenger taps one ("Switch"). "Keep waiting" keeps the search for the chosen type. A tap while one is being sent does nothing.
 */
function RideOtherTypes({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const toast = useToast();
  const { loadOrder } = useOrders();
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const run = async (key, job, done) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      const out = await job();
      if (done) toast.show(done(out), { tone: 'success' });
    } catch (e) {
      toast.show(e?.message || 'Could not do that. Please try again.', { tone: 'error' });
    } finally {
      await loadOrder(o.id, 'ride').catch(() => {});
      busyRef.current = false;
      setBusy('');
    }
  };
  return (
    <View style={[s.altCard, { borderColor: colors.primary }]} accessibilityLiveRegion="polite">
      <Text style={s.altTitle}>No driver nearby for your ride type</Text>
      <Text style={s.altSub}>These are available close to you now. Your ride changes only if you tap one.</Text>
      {o.alternatives.map(a => (
        <View key={a.id} style={s.altRow}>
          <View style={s.altImg}>
            <VehicleImage vehicle={{ name: a.name, image: a.image, icon: a.icon }} width={64} height={42} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.altName}>{a.name}</Text>
            <Text style={s.altMeta}>{a.etaMinutes} min away · ₹{a.fare}</Text>
          </View>
          <Press
            feel
            disabled={!!busy}
            onPress={() => run(`sw:${a.id}`, () => switchRideVehicle(o.id, a.id), out => `Now looking for ${/^[aeiou]/i.test(out.name) ? 'an' : 'a'} ${out.name || 'ride'}${out.promoDropped ? '. Your promo code was removed.' : '.'}`)}
            accessibilityRole="button"
            accessibilityLabel={`Switch to ${a.name}, ${a.etaMinutes} minutes away, ${a.fare} rupees`}
            style={[s.altBtn, { backgroundColor: colors.primary }, !!busy && { opacity: 0.5 }]}
          >
            <Text style={s.altBtnText}>{busy === `sw:${a.id}` ? '...' : 'Switch'}</Text>
          </Press>
        </View>
      ))}
      {o.alternativesPromoDropped ? <Text style={s.altNote}>Your promo code will be removed if you switch.</Text> : null}
      <Press feel disabled={!!busy} onPress={() => run('no', () => dismissRideAlternatives(o.id))} accessibilityRole="button" accessibilityLabel="Keep waiting for my ride type" style={s.altKeep}>
        <Text style={s.altKeepText}>{busy === 'no' ? 'Please wait...' : 'Keep waiting for my ride type'}</Text>
      </Press>
    </View>
  );
}

/** While a driver is being found: status with a turning ring and a moving bar, the ride and its fare, Trip Details, and a banner to raise the offer. */
/** Drivers' counter-offers on a searching ride (bidding vehicles): polled while the ride searches; the passenger takes one or declines it. Shows nothing when there are none. */
function RideBids({ o, onTaken }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const toast = useToast();
  const [bids, setBids] = useState([]);
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const load = useCallback(async () => {
    try { const d = await listRideBids(o.id); setBids(d?.results || []); } catch { /* the next poll tries again */ }
  }, [o.id]);
  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);
  const take = async b => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(b.id);
    try { const ride = await acceptRideBid(o.id, b.id); haptic('success'); toast.show('Driver confirmed.', { tone: 'success' }); onTaken?.(ride); }
    catch (e) { toast.show(e?.message || 'Could not take this offer.', { tone: 'error' }); load(); }
    finally { busyRef.current = false; setBusy(''); }
  };
  const decline = async b => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(b.id);
    try { await rejectRideBid(o.id, b.id); setBids(cur => cur.filter(x => x.id !== b.id)); }
    catch (e) { toast.show(e?.message || 'Could not decline.', { tone: 'error' }); }
    finally { busyRef.current = false; setBusy(''); }
  };
  if (!bids.length) return null;
  return (
    <View style={s.boostBox}>
      <View style={s.boostHead}>
        <TrendingUp size={24} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text style={s.boostTitle}>Drivers asked for a different price</Text>
          <Text style={s.boostSub}>Pick one, or keep waiting for a driver at your price</Text>
        </View>
      </View>
      {bids.map(b => (
        <View key={b.id} style={{ marginTop: 12 }}>
          <Text style={s.boostTitle}>{`₹${b.amount} · ${b.driver?.name || 'Driver'}`}</Text>
          <Text style={s.boostSub} numberOfLines={1}>{[b.driver?.rating ? `${b.driver.rating.toFixed(1)}★` : '', b.driver?.vehicle, b.driver?.vehicleNumber, `${b.expiresInSeconds}s left`].filter(Boolean).join(' · ')}</Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
            <Press feel disabled={!!busy} onPress={() => decline(b)} accessibilityRole="button" accessibilityLabel={`Decline the offer of ${b.amount} rupees`} style={[s.boostChip, { flex: 1 }, !!busy && { opacity: 0.5 }]}>
              <Text style={s.boostChipText}>No</Text>
            </Press>
            <Press feel disabled={!!busy} onPress={() => take(b)} accessibilityRole="button" accessibilityLabel={`Accept the offer of ${b.amount} rupees`} style={[s.boostChip, { flex: 2 }, !!busy && { opacity: 0.5 }]}>
              <Text style={s.boostChipText}>{busy === b.id ? '…' : `Accept ₹${b.amount}`}</Text>
            </Press>
          </View>
        </View>
      ))}
    </View>
  );
}

function RideSearching({ o, details, onToggle, onBoost, boosting, onTaken }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.searchCard}>
      <View style={s.searchHead}>
        <SearchSpinner />
        <View style={{ flex: 1 }}>
          <Text style={s.searchHeadTitle}>Finding your driver</Text>
          <Text style={s.searchSub}>Please wait, it won't take long…</Text>
        </View>
      </View>
      <SearchBar />
      {o.alternatives?.length ? <RideOtherTypes o={o} /> : null}
      <View style={s.srchRow}>
        <View style={s.rideLeft}>
          {o.vehicleImage ? <NetImage uri={o.vehicleImage} resizeMode="contain" style={{ width: 92, height: 60, backgroundColor: 'transparent' }} /> : <Car size={34} color={colors.textSecondary} />}
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={s.rideLabel}>Drop</Text>
            <Text style={s.rideName} numberOfLines={3}>{o.extra?.drop || o.title}</Text>
            <View style={s.payChip}>
              <Wallet size={14} color={colors.textSecondary} />
              <Text style={s.payChipText}>{cashLabel(o)}</Text>
            </View>
          </View>
        </View>
        <View style={s.rideDivider} />
        <View style={s.rideRight}>
          <Text style={s.fareValue}>₹{o.bill.total}</Text>
          <Text style={s.fareLabel}>Estimated Fare</Text>
        </View>
      </View>
      <Press feel onPress={onToggle} accessibilityRole="button" accessibilityLabel={details ? 'Hide trip details' : 'Show trip details'} accessibilityState={{ expanded: details }} style={s.tripBar}>
        {details ? <ChevronUp size={18} color={colors.text} /> : <ChevronDown size={18} color={colors.text} />}
        <Text style={s.tripBtnText}>Trip Details</Text>
      </Press>
      <RideBids o={o} onTaken={onTaken} />
      {o.boostSteps?.length || o.fareBoost ? (
        <View style={s.boostBox}>
          <View style={s.boostHead}>
            <TrendingUp size={24} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={s.boostTitle}>{o.boostSteps?.length ? 'Increase offer for faster pickup' : 'Offer is at the maximum'}</Text>
              <Text style={s.boostSub}>{o.fareBoost ? `You added ₹${o.fareBoost}` : 'Get a ride sooner'}</Text>
            </View>
          </View>
          {o.boostSteps?.length ? (
            <View style={s.boostRow}>
              {o.boostSteps.map(a => (
                <Press key={a} feel disabled={boosting} onPress={() => onBoost(a)} accessibilityRole="button" accessibilityLabel={`Add ${a} rupees to the fare`} style={[s.boostChip, boosting && { opacity: 0.5 }]}>
                  <Text style={s.boostChipText}>+ ₹{a}</Text>
                </Press>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
      {details ? (
        <View style={s.tripPanel}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ alignItems: 'center', paddingTop: 4 }}>
              <View style={[s.tripDot, { backgroundColor: colors.success }]} />
              <View style={[s.tripLine, { backgroundColor: colors.border }]} />
              <View style={[s.tripDot, { backgroundColor: colors.danger }]} />
            </View>
            <View style={{ flex: 1, gap: 14 }}>
              <View>
                <Text style={s.tripLabel}>PICKUP</Text>
                <Text style={s.tripPlace}>{o.extra?.pickup}</Text>
              </View>
              {(o.extra?.stops || []).map((p, i) => (
                <View key={i}>
                  <Text style={s.tripLabel}>STOP {i + 1}</Text>
                  <Text style={s.tripPlace}>{p.text || 'Selected location'}</Text>
                </View>
              ))}
              <View>
                <Text style={s.tripLabel}>DROP</Text>
                <Text style={s.tripPlace}>{o.extra?.drop}</Text>
              </View>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}
/** The search ran out of time with no driver: say so, show the trip, and let the customer start again with the same drop and ride. */
function RideBusy({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const again = () => {
    // An outstation trip or a parcel is booked on its own screen: a city-ride quote for the same drop would be refused (outside the zone).
    if (o.isOutstation) return nav.navigate('Outstation');
    if (o.isParcel) return nav.navigate('Parcel');
    const drop = o.dropLocation ? { lat: o.dropLocation.lat, lng: o.dropLocation.lng, text: o.extra?.drop || '' } : undefined;
    // the stops come back too: the same trip, not a shorter one
    nav.navigate('Taxi', { drop, stops: drop ? o.extra?.stops || [] : [], vehicleId: o.vehicleTypeId || undefined });
  };
  return (
    <View style={s.searchCard} accessibilityLiveRegion="polite">
      <View style={s.busyHead}>
        <Info size={22} color={colors.text} />
        <Text style={s.searchTitle}>Captains are busy</Text>
      </View>
      <Text style={[s.fareLabel, { marginTop: 6 }]}>No captain accepted this ride in time. Nothing was charged.</Text>
      <View style={[s.hr, { marginVertical: 14 }]} />
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ alignItems: 'center', paddingTop: 4 }}>
          <View style={[s.tripDot, { backgroundColor: colors.success }]} />
          <View style={[s.tripLine, { backgroundColor: colors.border }]} />
          <View style={[s.tripDot, { backgroundColor: colors.danger }]} />
        </View>
        <View style={{ flex: 1, gap: 12 }}>
          <Text style={s.tripPlace}>{o.extra?.pickup}</Text>
          {(o.extra?.stops || []).map((p, i) => (
            <Text key={i} style={s.tripPlace}>{`Stop ${i + 1}: ${p.text || 'Selected location'}`}</Text>
          ))}
          <Text style={s.tripPlace}>{o.extra?.drop}</Text>
        </View>
      </View>
      <GoldButton title="Try again" onPress={again} service="taxi" style={{ marginTop: 18 }} />
    </View>
  );
}
/** What a ride is doing now, in words: { title, sub }. */
function rideStatus(o, eta) {
  const done = o.status === 'completed';
  const cancelled = o.status === 'cancelled';
  const title = cancelled
    ? 'Ride cancelled'
    : done
    ? 'Ride completed!'
    : o.stage === 0
    ? 'Finding your driver'
    : o.stage === 1
    ? 'Your driver is on the way!'
    : o.stage === 2
    ? 'Your driver has arrived'
    : o.serverStatus === 'arrived'
    ? 'You have reached your drop'
    : 'You are on your trip';
  const sub = cancelled
    ? o.payment === 'wallet' && o.paid
      ? (o.refund?.amount > 0 ? `₹${o.refund.amount} refunded to your wallet` : 'Refunded to your wallet')
      : o.refund?.status === 'processed'
      ? `₹${o.refund.amount} refunded. It reaches your account in 3-5 working days`
      : o.paid
      ? 'Refund arrives in 3-5 working days'
      : o.cancellationCharge > 0
      ? `A cancellation fee of ₹${o.cancellationCharge} applies. It is added to your next ride.`
      : 'No payment was taken'
    : done
    ? 'Thanks for riding with us'
    : o.stage === 2
    ? 'Share your OTP with the driver to start'
    : o.stage === 3 && o.serverStatus === 'arrived'
    ? 'Your driver will end the trip'
    : [eta ? `Arriving in ${eta}` : '', o.extra?.distanceKm ? `${o.extra.distanceKm} km trip` : ''].filter(Boolean).join(' • ') || 'We will keep this updated';
  return { title, sub };
}
/** The top line of a live ride: what is happening now, and how far or how long. */
function RideBanner({ o, eta }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('taxi');
  const done = o.status === 'completed';
  const cancelled = o.status === 'cancelled';
  const { title, sub } = rideStatus(o, eta);
  return (
    <View style={s.rideBanner}>
      <View style={[s.rideBannerIcon, { backgroundColor: cancelled ? colors.danger : done ? colors.success : v.color }]}>
        {done ? <Check size={24} color={colors.onPrimary} strokeWidth={3} /> : cancelled ? <XCircle size={24} color={colors.onPrimary} /> : <Navigation size={22} color={v.ink || colors.text} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.rideBannerTitle}>{title}</Text>
        <Text style={s.rideBannerSub}>{sub}</Text>
      </View>
      {done || cancelled ? <Text style={s.rideBannerFare}>₹{o.bill.total}</Text> : null}
    </View>
  );
}
const NotFound = ({ title }) => {
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title={title} />
      <EmptyState
        icon={HelpCircle}
        title="We could not find this order"
        body="It may have been removed. Your other orders are in the Orders tab."
        actionLabel="Go to orders"
        onAction={() => goToTab('Orders')}
      />
    </View>
  );
};
/** The route of a ride in the sheet: pickup and drop with their dots, then what it costs and how it is paid. */
function RideTripCard({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.liveTrip}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ alignItems: 'center', paddingTop: 4 }}>
          <View style={[s.tripDot, { backgroundColor: colors.success }]} />
          <View style={[s.tripLine, { backgroundColor: colors.border }]} />
          <View style={[s.tripDot, { backgroundColor: colors.danger }]} />
        </View>
        <View style={{ flex: 1, gap: 14 }}>
          <Text style={s.tripPlace} numberOfLines={2}>{o.extra?.pickup}</Text>
          {(o.extra?.stops || []).map((p, i) => (
            <Text key={i} style={s.tripPlace} numberOfLines={1}>Stop {i + 1}: {p.text || 'Selected location'}</Text>
          ))}
          <Text style={s.tripPlace} numberOfLines={2}>{o.extra?.drop}</Text>
        </View>
      </View>
      <View style={[s.hr, { marginVertical: 12 }]} />
      {o.bill.cancellationDue > 0 ? (
        <View style={[s.liveTripFoot, { marginBottom: 6 }]}>
          <Text style={s.fareLabel}>Earlier cancellation fee</Text>
          <Text style={s.fareLabel}>₹{o.bill.cancellationDue}</Text>
        </View>
      ) : null}
      <View style={s.liveTripFoot}>
        <Text style={s.fareLabel}>{cashLabel(o) === 'Cash' ? 'Paying via cash' : `Paying via ${cashLabel(o)}`}</Text>
        <Text style={s.liveFare}>₹{o.bill.total}</Text>
      </View>
    </View>
  );
}

/** The driver in one line for the always-visible part of the sheet: avatar, name and rating, the number plate, the vehicle and a round Call button. */
function RideDriverRow({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const unread = useRideChatUnread(o.id, o.status === 'active' && !!o.partner);
  const p = o.partner;
  const name = p?.name || 'Your driver';
  const [vehicleText, plate] = String(p?.vehicle || '').split(' · ');
  return (
    <View style={s.sheetDriver}>
      <View style={s.sheetAvatar} accessibilityLabel={p?.photo ? `Photo of ${name}` : undefined}>
        {/* the driver's own picture when they have one (the letter stays underneath if it cannot load) */}
        <Text style={s.sheetAvatarText}>{name.slice(0, 1).toUpperCase()}</Text>
        {p?.photo ? <NetImage uri={p.photo} style={s.sheetPhoto} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <View style={s.sheetNameRow}>
          <Text style={s.sheetName} numberOfLines={1}>{name}</Text>
        </View>
        {p?.vehicle ? (
          <View style={s.sheetPlateRow}>
            <View style={s.sheetPlate}>
              <Text style={s.sheetPlateText} numberOfLines={1}>{plate || vehicleText}</Text>
            </View>
            {plate && vehicleText ? <Text style={s.sheetVehicle} numberOfLines={1}>{vehicleText}</Text> : null}
            {p?.rating ? (
              <View style={s.sheetRate}>
                <Star size={12} color={colors.gold} fill={colors.gold} />
                <Text style={s.sheetRateText}>{Number(p.rating).toFixed(1)}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      <Press feel onPress={() => nav.navigate('RideChat', { rideId: o.id, name, phone: p?.phone || '', plate: plate || vehicleText || '' })} accessibilityRole="button" accessibilityLabel={unread ? `Message ${name}, ${unread} new` : `Message ${name}`} style={s.sheetChat}>
        <MessageCircle size={20} color={colors.text} />
        {unread > 0 ? (
          <View style={s.chatBadge}>
            <Text style={s.chatBadgeText}>{unread > 9 ? '9+' : unread}</Text>
          </View>
        ) : null}
      </Press>
      {p?.phone ? (
        <Press feel onPress={() => Linking.openURL(`tel:${p.phone}`)} accessibilityRole="button" accessibilityLabel={`Call ${name}`} style={s.sheetCall}>
          <Phone size={20} color={colors.onPrimary} />
        </Press>
      ) : null}
    </View>
  );
}

/** Share the ride (a live link) and cancel it, side by side at the foot of the sheet. */
function RideSheetActions({ o, onCancel, cancelling }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const toast = useToast();
  const [sharing, setSharing] = useState(false);
  // One tap makes a link that follows this ride and opens the phone's share sheet. A second tap while it is being made does nothing.
  const shareRideLink = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const { url } = await shareRide(o.id);
      await Share.share({ message: `Follow my ride live: ${url}` });
    } catch (e) {
      toast.show(e?.message || 'Could not make the link. Please try again.');
    } finally {
      setSharing(false);
    }
  };
  return (
    <View style={s.sheetActions}>
      <Press feel onPress={shareRideLink} disabled={sharing} accessibilityRole="button" accessibilityLabel="Share ride with someone" style={[s.actionBtn, sharing && { opacity: 0.5 }]}>
        <Share2 size={18} color={colors.text} />
        <Text style={s.actionText}>{sharing ? 'Please wait...' : 'Share ride'}</Text>
      </Press>
      {canCancel(o) ? (
        <Press feel onPress={onCancel} disabled={cancelling} accessibilityRole="button" accessibilityLabel="Cancel ride" style={[s.actionBtn, s.actionDanger, cancelling && { opacity: 0.5 }]}>
          <XCircle size={18} color={colors.danger} />
          <Text style={[s.actionText, { color: colors.danger }]}>{cancelling ? 'Please wait...' : 'Cancel ride'}</Text>
        </Press>
      ) : null}
    </View>
  );
}

/** A ride booked for later: when, where, the fare, and the one thing a passenger can do before it starts (cancel, free). No map, no driver yet. */
function RideScheduledView({ o, onCancel, cancelling }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageHeader
        title="Scheduled ride"
        subtitle={whenLabel(o.scheduledFor)}
        left={
          <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.trackBack}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
        }
      />
      <ScrollView contentContainerStyle={s.trackList} showsVerticalScrollIndicator={false}>
        <Section title="Pickup time">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Clock size={20} color={colors.text} />
            <Text style={s.actionText}>{whenLabel(o.scheduledFor)}</Text>
          </View>
          <Text style={{ marginTop: 8, fontSize: 13, color: colors.textSecondary }}>
            We start finding your driver about 10 minutes before. You will get a notification when we do.
          </Text>
        </Section>
        <Section title="Trip">
          <Text style={{ fontSize: 13, color: colors.textSecondary }}>Pickup</Text>
          <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>{o.extra?.pickup || 'Pickup'}</Text>
          {(o.extra?.stops || []).map((st, i) => (
            <View key={`${i}-${st.text}`}>
              <Text style={{ marginTop: 10, fontSize: 13, color: colors.textSecondary }}>Stop {i + 1}</Text>
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>{st.text || 'Stop'}</Text>
            </View>
          ))}
          <Text style={{ marginTop: 10, fontSize: 13, color: colors.textSecondary }}>Drop</Text>
          <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>{o.extra?.drop || 'Drop'}</Text>
          <Text style={{ marginTop: 12, fontSize: 13, color: colors.textSecondary }}>{`₹${o.bill.total} · ${o.payment === 'wallet' ? 'Wallet' : 'Cash'}`}</Text>
        </Section>
        <Press feel onPress={onCancel} disabled={cancelling} accessibilityRole="button" accessibilityLabel="Cancel scheduled ride" style={[s.actionBtn, s.actionDanger, { marginTop: 16 }, cancelling && { opacity: 0.5 }]}>
          <XCircle size={18} color={colors.danger} />
          <Text style={[s.actionText, { color: colors.danger }]}>{cancelling ? 'Please wait...' : 'Cancel ride'}</Text>
        </Press>
      </ScrollView>
    </View>
  );
}

/**
 * A live ride (searching, on the way, arriving, on the trip): the map fills the screen and everything else sits in a sheet at the bottom,
 * the way Rapido, Uber and Ola do it. While searching the map shows a soft circle around the pickup and the cars near it; once a driver has
 * the ride it shows the driver's vehicle coming to the pickup, then the trip to the drop.
 */
function RideLiveView({ o, eta, driverPos, rideMap, tripOpen, onToggleTrip, onBoost, boosting, onTaken, onCancel, cancelling }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const mapStyle = useMapStyle();
  const map = useRef(null);
  const [ready, setReady] = useState(false);
  // The sheet slides between two rests: open (everything) and peek (status and driver only, so the map shows). `ty` is how far it is pushed down.
  const maxH = Math.round(height * 0.72);
  const bottomPad = insets.bottom + 12;
  const [fullH, setFullH] = useState(0);
  const [peekH, setPeekH] = useState(0);
  const [peeking, setPeeking] = useState(false);
  const ty = useRef(new Animated.Value(0)).current;
  const dragFrom = useRef(0);
  const peekY = Math.max(0, fullH - peekH); // how far down the peek rest is (the peek block carries its own bottom padding)
  const peekYRef = useRef(0);
  peekYRef.current = peekY;
  const snap = useCallback(
    toPeek => {
      setPeeking(toPeek);
      Animated.timing(ty, { toValue: toPeek ? peekYRef.current : 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    },
    [ty],
  );
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 6 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderGrant: () => ty.stopAnimation(v => { dragFrom.current = v; }),
        onPanResponderMove: (_, g) => ty.setValue(Math.min(Math.max(dragFrom.current + g.dy, 0), peekYRef.current)),
        onPanResponderRelease: (_, g) => {
          const y = Math.min(Math.max(dragFrom.current + g.dy, 0), peekYRef.current);
          snap(g.vy > 0.4 ? true : g.vy < -0.4 ? false : y > peekYRef.current / 2);
        },
      }),
    [ty, snap],
  );
  // the content changed height while peeking (the driver arrived, the trip started): stay at the peek rest
  useEffect(() => {
    if (peeking) ty.setValue(peekY);
  }, [peekY, peeking, ty]);
  // the part of the screen the sheet covers: the map is framed in what is left
  const sheetH = fullH ? (peeking ? peekH : fullH) : 360;
  const pickup = o.pickupLocation;
  const drop = o.dropLocation;
  const searching = o.stage === 0;
  const driver = o.stage >= 1 ? driverPos : null;
  const path = useMemo(() => decodePolyline(rideMap.polyline), [rideMap.polyline]);
  const vehicle = useMemo(() => ({ name: o.title, image: o.vehicleImage, icon: o.vehicleIcon }), [o.title, o.vehicleImage, o.vehicleIcon]);
  const short = t => String(t || '').split(',').slice(0, 2).join(',').trim();

  const stops = (o.extra?.stops || []).filter(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lng));
  const stopsKey = stops.map(p => `${p.lat},${p.lng}`).join('|');

  useEffect(() => {
    if (!ready || !map.current) return;
    // pickup, drop and the stops are always in view, with the driver and the road
    const pts = [...path, ...[pickup, ...stops, drop, driver].filter(Boolean).map(p => ({ latitude: p.lat, longitude: p.lng }))];
    if (pts.length === 1) {
      map.current.animateToRegion({ latitude: pts[0].latitude, longitude: pts[0].longitude, latitudeDelta: 0.006, longitudeDelta: 0.006 }, 400);
    } else if (pts.length > 1) {
      map.current.fitToCoordinates(pts, { edgePadding: tripPadding(width, height - insets.top - 64 - sheetH), animated: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pickup?.lat, pickup?.lng, drop?.lat, drop?.lng, stopsKey, driver?.lat, driver?.lng, sheetH, path, width, height]);

  const goBack = () => (nav.canGoBack() ? nav.goBack() : goToTab('Home'));
  const showOtp = !!o.otp && o.stage >= 1;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <MapView
        ref={map}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        customMapStyle={mapStyle}
        initialRegion={pickup ? { latitude: pickup.lat, longitude: pickup.lng, latitudeDelta: 0.008, longitudeDelta: 0.008 } : undefined}
        mapPadding={{ top: insets.top + 64, right: 0, bottom: sheetH, left: 0 }}
        onMapReady={() => setReady(true)}
        toolbarEnabled={false}
        showsCompass={false}
        showsMyLocationButton={false}
        accessibilityLabel="Live map of your ride"
      >
        {searching && pickup ? (
          <Circle center={{ latitude: pickup.lat, longitude: pickup.lng }} radius={260} fillColor={`${colors.primary}22`} strokeColor={`${colors.primary}66`} strokeWidth={1} />
        ) : null}
        {path.length > 1 ? (
          <>
            <Polyline coordinates={path} strokeColor={ROUTE_EDGE} strokeWidth={10} lineJoin="round" lineCap="round" zIndex={1} />
            <Polyline coordinates={path} strokeColor={ROUTE_LINE} strokeWidth={5} lineJoin="round" lineCap="round" zIndex={2} />
          </>
        ) : null}
        {pickup ? <LabelPin coordinate={{ latitude: pickup.lat, longitude: pickup.lng }} label={short(o.extra?.pickup) || 'Pickup'} color={colors.success} /> : null}
        {drop ? <LabelPin coordinate={{ latitude: drop.lat, longitude: drop.lng }} label={short(o.extra?.drop) || 'Drop'} color={colors.danger} /> : null}
        {stops.map((p, i) => (
          <LabelPin key={`stop-${i}`} coordinate={{ latitude: p.lat, longitude: p.lng }} label={`Stop ${i + 1}`} color={colors.text} />
        ))}
        {searching ? (rideMap.cars || []).map(c => <DriverMarker key={c.id} coordinate={{ latitude: c.lat, longitude: c.lng }} vehicle={vehicle} />) : null}
        {driver ? <DriverMarker coordinate={{ latitude: driver.lat, longitude: driver.lng }} vehicle={vehicle} /> : null}
      </MapView>

      <Press feel onPress={goBack} accessibilityLabel="Back" accessibilityRole="button" style={[s.liveBack, { top: insets.top + 12 }]}>
        <ArrowLeft size={22} color={colors.text} />
      </Press>

      <Animated.View
        style={[s.liveSheet, { maxHeight: maxH, transform: [{ translateY: ty }] }]}
        onLayout={e => setFullH(Math.round(e.nativeEvent.layout.height))}
      >
        {/* the part that is always visible; drag it (or tap the handle) to slide the sheet down and up */}
        <View {...pan.panHandlers} onLayout={e => setPeekH(Math.round(e.nativeEvent.layout.height))}>
          <Press onPress={() => snap(!peeking)} accessibilityRole="button" accessibilityLabel={peeking ? 'Show ride details' : 'Show more of the map'} style={s.sheetGrab}>
            <View style={[s.liveHandle, { backgroundColor: colors.border }]} />
          </Press>
          <View style={[s.sheetPeek, { paddingBottom: bottomPad }]}>
            {searching ? (
              <RideSearching o={o} details={tripOpen} onToggle={onToggleTrip} onBoost={onBoost} boosting={boosting} onTaken={onTaken} />
            ) : (
              <>
                <View>
                  <Text style={s.sheetTitle} numberOfLines={1}>{rideStatus(o, eta).title}</Text>
                  <Text style={s.sheetSub} numberOfLines={1}>{rideStatus(o, eta).sub}</Text>
                </View>
                {showOtp ? (
                  <View style={s.sheetOtp} accessibilityLabel={`Share this OTP with your driver: ${String(o.otp).split('').join(' ')}`}>
                    <Text style={s.sheetOtpLabel}>Share this OTP with your driver</Text>
                    <Text style={s.sheetOtpCode}>{o.otp}</Text>
                  </View>
                ) : null}
                {o.partner ? <RideDriverRow o={o} /> : null}
              </>
            )}
          </View>
        </View>
        <ScrollView style={s.sheetMore} showsVerticalScrollIndicator={false} bounces={false} contentContainerStyle={[s.liveBody, { paddingBottom: bottomPad }]}>
          {searching ? (
            <RideSheetActions o={o} onCancel={onCancel} cancelling={cancelling} />
          ) : (
            <>
              <RideTripCard o={o} />
              <RideSheetActions o={o} onCancel={onCancel} cancelling={cancelling} />
            </>
          )}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const whenOf = ms => {
  const d = new Date(ms);
  const h = d.getHours();
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`;
};
/** A finished ride: the total and how the trip went, the driver, the route, the bill, a rating, and a way to ride again. */
/** A finished ride that is paid online and not paid yet: one button that opens Razorpay for the ride's fare, then has the server check it. A second tap while it is open does nothing. */
function RidePayDue({ o }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const toast = useToast();
  const { user } = useAuth();
  const { loadOrder } = useOrders();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const pay = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const order = await createRidePayment(o.id);
      const result = await openRazorpay(order, user, `Ride ${o.code || ''}`.trim());
      await verifyRidePayment(o.id, result);
      toast.show('Payment received. Thank you!', { tone: 'success' });
      await loadOrder(o.id, 'ride');
    } catch (e) {
      toast.show(e?.message || 'The payment was not completed. You have not been charged.', { tone: 'error' });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <View style={[s.rcCard, { borderColor: colors.primary, borderWidth: 1.5 }]}>
      <Text style={s.rcName}>Pay for this ride</Text>
      <Text style={{ marginTop: 4, marginBottom: 12, fontSize: 13, color: colors.textSecondary }}>You chose to pay online. Pay ₹{o.bill.total} by UPI, card or netbanking.</Text>
      <GoldButton title={busy ? 'Please wait...' : `Pay ₹${o.bill.total}`} onPress={pay} disabled={busy} service="taxi" />
    </View>
  );
}

function RideCompleted({ o, onRate }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const p = o.partner;
  const name = p?.name || 'your driver';
  const parts = String(p?.vehicle || '').split(' · ');
  const plate = parts.length > 1 ? parts[1] : parts[0];
  const vehicleText = parts.length > 1 ? parts[0] : '';
  const stats = [
    o.extra?.distanceKm ? { Icon: MapPin, text: `${o.extra.distanceKm} km` } : null,
    o.extra?.minutes ? { Icon: Clock, text: durationLabel(o.extra.minutes) } : null,
    o.scheduledFor || o.createdAt ? { Icon: Calendar, text: whenOf(o.scheduledFor || o.createdAt) } : null, // booked for later: when it was ridden
  ].filter(Boolean);
  const again = () => {
    // An outstation trip or a parcel is booked on its own screen: a city-ride quote for the same drop would be refused (outside the zone).
    if (o.isOutstation) return nav.navigate('Outstation');
    if (o.isParcel) return nav.navigate('Parcel');
    const drop = o.dropLocation ? { lat: o.dropLocation.lat, lng: o.dropLocation.lng, text: o.extra?.drop || '' } : undefined;
    // the stops come back too: the same trip, not a shorter one
    nav.navigate('Taxi', { drop, stops: drop ? o.extra?.stops || [] : [], vehicleId: o.vehicleTypeId || undefined });
  };
  return (
    <View style={{ gap: 14 }}>
      {/* the result: a green tick in a soft halo with a few confetti dashes, the fare, and a "paid" pill */}
      <View style={s.rcHero}>
        <View style={s.rcHalo}>
          <View style={[s.rcDash, { top: 10, left: 6, backgroundColor: colors.green, transform: [{ rotate: '-30deg' }] }]} />
          <View style={[s.rcDash, { top: 4, left: 40, backgroundColor: colors.gold, transform: [{ rotate: '20deg' }] }]} />
          <View style={[s.rcDash, { top: 26, right: 2, backgroundColor: colors.gold, transform: [{ rotate: '-70deg' }] }]} />
          <View style={[s.rcDash, { top: 16, right: 22, backgroundColor: colors.green, transform: [{ rotate: '40deg' }] }]} />
          <View style={s.rcCheck}>
            <Check size={32} color={colors.onPrimary} strokeWidth={3.2} />
          </View>
        </View>
        <Text style={s.rcTitle}>Ride completed</Text>
        <Text style={s.rcFare}>₹{o.bill.total}</Text>
        <View style={s.rcPaid}>
          <CheckCircle2 size={16} color={colors.green} />
          <Text style={s.rcPaidText}>{o.payOnlineDue ? 'Payment due' : o.paid || o.payment !== 'cod' ? 'Paid' : 'Paid in cash'} · Thanks for riding with us</Text>
        </View>
      </View>

      {o.payOnlineDue ? <RidePayDue o={o} /> : null}

      {stats.length ? (
        <View style={s.rcStats}>
          {stats.map(({ Icon, text }, i) => (
            <React.Fragment key={text}>
              {i > 0 ? <View style={s.rcStatSep} /> : null}
              <View style={[s.rcStat, i === stats.length - 1 && stats.length > 1 && s.rcStatWide]}>
                <Icon size={15} color={colors.text} />
                <Text style={s.rcStatText} numberOfLines={1}>{text}</Text>
              </View>
            </React.Fragment>
          ))}
        </View>
      ) : null}

      {p ? (
        <View style={[s.rcCard, s.rcDriver]}>
          <View style={s.rcAvatarWrap}>
            <View style={s.rcAvatar} accessibilityLabel={p.photo ? `Photo of ${name}` : undefined}>
              <Text style={s.rcAvatarText}>{name.slice(0, 1).toUpperCase()}</Text>
              {p.photo ? <NetImage uri={p.photo} style={s.rcPhoto} /> : null}
            </View>
            <View style={s.rcVehicleBadge}>
              <Car size={12} color={colors.surface} />
            </View>
          </View>
          <View style={{ flex: 1 }}>
            <View style={s.sheetNameRow}>
              <Text style={s.rcName} numberOfLines={1}>{name}</Text>
              {p.rating ? (
                <View style={s.sheetRate}>
                  <Star size={12} color={colors.gold} fill={colors.gold} />
                  <Text style={s.rcRateText}>{Number(p.rating).toFixed(1)}</Text>
                </View>
              ) : null}
            </View>
            {plate || vehicleText ? (
              <View style={s.rcPlate}>
                <Text style={s.rcPlateText} numberOfLines={1}>{plate || vehicleText}</Text>
              </View>
            ) : null}
          </View>
          {p.phone ? (
            <Press feel onPress={() => Linking.openURL(`tel:${p.phone}`)} accessibilityRole="button" accessibilityLabel={`Call ${name}`} style={s.rcCall}>
              <Phone size={18} color={colors.text} />
            </Press>
          ) : null}
        </View>
      ) : null}

      <View style={s.rcCard}>
        <View style={s.rcHeadRow}>
          <Route size={18} color={colors.text} />
          <Text style={s.rcHead}>Trip details</Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 14 }}>
          <View style={{ alignItems: 'center', paddingTop: 4 }}>
            <View style={[s.rcDot, { backgroundColor: colors.success }]} />
            <View style={[s.tripLine, { backgroundColor: colors.border }]} />
            <View style={[s.rcDot, { backgroundColor: colors.danger }]} />
          </View>
          <View style={{ flex: 1, gap: 16 }}>
            <View>
              <Text style={s.tripLabel}>PICKUP</Text>
              <Text style={s.rcPlace}>{o.extra?.pickup}</Text>
            </View>
            {(o.extra?.stops || []).map((q, i) => (
              <View key={i}>
                <Text style={s.tripLabel}>STOP {i + 1}</Text>
                <Text style={s.rcPlace}>{q.text || 'Selected location'}</Text>
              </View>
            ))}
            <View>
              <Text style={s.tripLabel}>DROP</Text>
              <Text style={s.rcPlace}>{o.extra?.drop}</Text>
            </View>
          </View>
        </View>
      </View>

      <View style={s.rcCard}>
        <View style={s.rcHeadRow}>
          <Receipt size={18} color={colors.text} />
          <Text style={s.rcHead}>Fare breakdown</Text>
        </View>
        <Row k="Ride fare" v={`₹${o.bill.subtotal}`} />
        {o.bill.cancellationDue > 0 ? <Row k="Earlier cancellation fee" v={`₹${o.bill.cancellationDue}`} /> : null}
        <View style={s.rcTotal}>
          <Text style={s.rcTotalK}>Total</Text>
          <Text style={s.rcTotalV}>₹{o.bill.total}</Text>
        </View>
        <View style={s.rcPay}>
          <Wallet size={16} color={colors.textSecondary} />
          <Text style={s.rcPayText}>{cashLabel(o)}</Text>
        </View>
      </View>

      <View style={s.rcRate}>
        <View style={s.rcRateIcon}>
          <Star size={20} color={colors.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.rcRateTitle}>{o.rating ? 'Thanks for rating!' : 'How was your ride?'}</Text>
          <Text style={s.rcRateSub}>Your feedback helps us improve</Text>
        </View>
        <View style={{ flexDirection: 'row' }}>
          {[1, 2, 3, 4, 5].map(n => (
            <Press key={n} disabled={!!o.rating} onPress={() => onRate(n)} accessibilityRole="button" accessibilityLabel={`Rate ${n} star${n > 1 ? 's' : ''}`} style={s.rcStar}>
              <Star size={20} color={colors.primary} fill={n <= o.rating ? colors.primary : 'transparent'} />
            </Press>
          ))}
        </View>
      </View>

      <Press feel onPress={again} accessibilityRole="button" accessibilityLabel="Book this ride again">
        <LinearGradient colors={colors.primaryGradient || [colors.primary, colors.primaryDark]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={s.rcAgain}>
          <Text style={s.rcAgainText}>Book again</Text>
          <ArrowRight size={18} color={colors.onPrimary} strokeWidth={2.6} />
        </LinearGradient>
      </Press>
      <Press onPress={() => nav.navigate('TaxiNewTicket', { rideId: o.id, rideTitle: o.title })} accessibilityRole="button" accessibilityLabel="Need help with this ride?" style={s.linkRow}>
        <HelpCircle size={16} color={colors.primary} />
        <Text style={s.link}>Need help with this ride?</Text>
        <ChevronRight size={16} color={colors.primary} />
      </Press>
    </View>
  );
}

/** The whole page of a finished ride: a soft green wash at the top, a round back button with the title, and the ride below. */
function RideCompletedScreen({ o, onRate }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={[colors.greenLight, colors.bg]} style={s.rcWash} pointerEvents="none" />
      <View style={[s.rcBar, { paddingTop: insets.top + 8 }]}>
        <Press onPress={() => (nav.canGoBack() ? nav.goBack() : goToTab('Home'))} accessibilityRole="button" accessibilityLabel="Go back" style={s.rcBack}>
          <ArrowLeft size={22} color={colors.text} />
        </Press>
        <Text style={s.rcBarTitle} accessibilityRole="header">Ride details</Text>
        <View style={s.rcBack} />
      </View>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 30 }}>
        <RideCompleted o={o} onRate={onRate} />
      </ScrollView>
    </View>
  );
}

export function OrderTrackingScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { params } = useRoute();
  const insets = useSafeAreaInsets();
  const dialog = useDialog();
  const toast = useToast();
  const { getOrder, cancelOrder, rateOrder, boostRide, loadOrder, live: socketLive } = useOrders();
  const { reload: reloadWallet } = useWallet();
  const o = getOrder(params?.id);
  const route = useLiveRoute(o);
  const [boosting, setBoosting] = useState(false);
  const rideDriver = useRideDriver(o);
  const rideMap = useRideMap(o, rideDriver || o?.driverLocation || null);
  const busy = useRef(false);
  const [cancelling, setCancelling] = useState(false);
  const [reasonAsk, setReasonAsk] = useState(null); // { list, resolve } while the "why cancel" sheet is open
  const [tripOpen, setTripOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // Open on fresh data: a push or a deep link may arrive before the list refresh.
  useEffect(() => {
    let alive = true;
    if (params?.id) {
      loadOrder(params.id, params.type).finally(() => alive && setLoaded(true));
    }
    return () => {
      alive = false;
    };
  }, [params?.id, params?.type, loadOrder]);
  // While the order is live, keep the full copy fresh (delivery code, rider, whether it can still be cancelled).
  const live = o?.status === 'active';
  const focused = useIsFocused();
  useEffect(() => {
    if (!params?.id || !live || !focused) return undefined;
    // the server's events reload it as things change; this timer is the safety net
    const t = setInterval(() => {
      loadOrder(params.id, params.type);
    }, socketLive && o?.type !== 'ride' ? 30000 : 4000);
    return () => clearInterval(t);
  }, [params?.id, params?.type, live, focused, loadOrder, socketLive, o?.type]);
  if (!o) {
    if (!loaded && params?.id) {
      return (
        <View style={{ flex: 1, backgroundColor: colors.bg }}>
          <ScreenHeader title="Track order" />
          <View style={{ padding: 16, gap: 12 }}>
            <Skeleton height={110} />
            <Skeleton height={150} />
          </View>
        </View>
      );
    }
    return <NotFound title="Track order" />;
  }
  const isRide = o.type === 'ride';
  const noun = nounOf(o);
  // food and grocery: as soon as a delivery partner has taken the order (so the customer can message or call them before pickup)
  const showPartner =
    o.status === 'active' &&
    !!o.partner &&
    (o.type === 'food' || o.type === 'grocery' || o.stage >= 1);
  const eta = route.eta ? `${route.eta} min` : o.eta || '';
  const cancel = async () => {
    if (busy.current) return;
    busy.current = true;
    setCancelling(true);
    try {
      // A ride asks WHY first (the admin's list; the sheet is also the confirmation). No list, or any other order: the plain confirm.
      let reason = 'Cancelled by customer';
      let reasons = isRide ? await listCancelReasons() : [];
      // A ride booked for later has no driver yet: reasons about the driver ("Driver is taking too long") make no sense for it.
      if (o.scheduled) reasons = reasons.filter(r => !/driver|captain/i.test(r));
      if (reasons.length) {
        const picked = await new Promise(resolve => setReasonAsk({ list: reasons, resolve }));
        if (!picked) return;
        reason = picked;
      } else {
        // What cancelling costs RIGHT NOW comes from the server and is said BEFORE the customer confirms: after the kitchen starts, a prepaid order's money
        // can go to the restaurant, and "This cannot be undone" alone hid that.
        let body = 'This cannot be undone.';
        if (o.type === 'food' || o.type === 'grocery') {
          try {
            const q = await cancelQuote(o.type === 'grocery' ? 'qc' : 'food', o.id);
            if (q && q.allowed === false) {
              toast.show(q.message || `This ${noun} can no longer be cancelled.`, { tone: 'error' });
              return;
            }
            if (q) {
              const lost = Number(q.totalDeduction) || 0;
              const back = Number(q.refundAmount) || 0;
              if (q.paid > 0 && lost > 0) body = `₹${lost} of the ₹${q.paid} you paid will not be refunded (${back > 0 ? `you get ₹${back} back` : 'nothing comes back'}). This cannot be undone.`;
              else if (q.paid > 0) body = `You get all ₹${q.paid} back${q.refundDestination === 'wallet' ? ' in your wallet' : ''}. This cannot be undone.`;
              else if (lost > 0) body = `A cancellation charge of ₹${lost} applies. This cannot be undone.`;
            }
          } catch (_) { /* no quote: the plain confirm, the server still decides */ }
        }
        const ok = await dialog.confirm({
          title: `Cancel this ${noun}?`,
          body,
          confirmLabel: `Cancel ${noun}`,
          cancelLabel: `Keep ${noun}`,
          destructive: true,
        });
        if (!ok) return;
      }
      // The server decides: the order may have moved on while the dialog was open.
      const r = await cancelOrder(o.id, reason);
      if (!r.ok) {
        haptic('error');
        toast.show(
          r.message || `Too late to cancel. This ${noun} has already moved on.`,
          { tone: 'error' },
        );
        return;
      }
      reloadWallet();
      const refunded = Number(r.refund?.amount) || 0;
      const cap = `${noun[0].toUpperCase()}${noun.slice(1)}`;
      toast.show(
        refunded > 0
          ? `${cap} cancelled. ₹${refunded} will be refunded${
              o.payment === 'wallet' ? ' to your wallet' : ''
            }.`
          : `${cap} cancelled.`,
        { tone: 'success' },
      );
    } finally {
      busy.current = false;
      setCancelling(false);
    }
  };
  const boost = async amount => {
    if (boosting) return;
    setBoosting(true);
    try {
      await boostRide(o.id, amount);
      haptic('success');
      toast.show(`Fare raised by ₹${amount}.`, { tone: 'success' });
    } catch (e) {
      toast.show(e?.message || 'Could not raise the fare.', { tone: 'error' });
    } finally {
      setBoosting(false);
    }
  };
  const rate = async r => {
    try {
      await rateOrder(o.id, r);
    } catch (e) {
      toast.show(e?.message || 'Could not save your rating.', { tone: 'error' });
    }
  };
  if (isRide && !o.isParcel && o.scheduled && o.status === 'active') {
    return (
      <>
        <RideScheduledView o={o} onCancel={cancel} cancelling={cancelling} />
        <CancelReasonSheet
          visible={!!reasonAsk}
          reasons={reasonAsk?.list}
          noun={noun}
          onPick={r => { reasonAsk?.resolve(r); setReasonAsk(null); }}
          onClose={() => { reasonAsk?.resolve(null); setReasonAsk(null); }}
        />
      </>
    );
  }
  if (isRide && !o.isParcel && o.status === 'active') {
    return (
      <>
      <RideLiveView
        o={o}
        eta={eta}
        driverPos={rideDriver || o.driverLocation || null}
        rideMap={rideMap}
        tripOpen={tripOpen}
        onToggleTrip={() => setTripOpen(v => !v)}
        onBoost={boost}
        boosting={boosting}
        onTaken={() => loadOrder(o.id, 'ride').catch(() => {})}
        onCancel={cancel}
        cancelling={cancelling}
      />
      <CancelReasonSheet
        visible={!!reasonAsk}
        reasons={reasonAsk?.list}
        noun={noun}
        onPick={r => { reasonAsk?.resolve(r); setReasonAsk(null); }}
        onClose={() => { reasonAsk?.resolve(null); setReasonAsk(null); }}
      />
      </>
    );
  }
  if (isRide && !o.isParcel && o.status === 'completed') {
    return <RideCompletedScreen o={o} onRate={rate} />;
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageHeader
        title={
          isRide ? (o.isParcel ? 'Your parcel' : 'Your ride') : o.type === 'service' ? 'Your booking' : 'Track order'
        }
        subtitle={o.title}
        left={
          <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.trackBack}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
        }
      />
      <ScrollView
        contentContainerStyle={s.trackList}
        showsVerticalScrollIndicator={false}
      >
        {isRide && !o.isParcel ? (o.status === 'active' && o.stage === 0 ? <RideSearching o={o} details={tripOpen} onToggle={() => setTripOpen(v => !v)} onBoost={boost} boosting={boosting} /> : o.status === 'cancelled' && o.cancelReason === 'no_driver_available' ? <RideBusy o={o} /> : <RideBanner o={o} eta={eta} />) : (
        <View style={[s.hero, { backgroundColor: statusColor(o, colors) }]}>
          <View style={s.heroTop}>
            <View style={s.heroIcon}>
              {o.status === 'cancelled' ? (
                <XCircle size={18} color={colors.onPrimary} />
              ) : o.status === 'completed' ? (
                <Check size={18} color={colors.onPrimary} strokeWidth={3} />
              ) : (
                <Clock size={18} color={colors.onPrimary} />
              )}
            </View>
            <Text style={s.heroLabel}>
              {o.status === 'active' && eta && !riderAtDoor(o) ? (route.leg === 'restaurant' ? `Rider reaches the ${o.type === 'grocery' ? 'store' : 'restaurant'} in` : 'Arriving in') : 'Status'}
            </Text>
          </View>
          <Text style={s.heroTitle}>
            {o.status === 'active' && eta && !riderAtDoor(o) ? eta : bulkWaiting(o) ? 'Waiting for the store to confirm' : statusText(o)}
          </Text>
          <Text style={s.heroSub}>
            {bulkWaiting(o)
              ? bulkWaitNote(o)
              : riderAtDoor(o)
              ? 'Share your delivery code to receive the order'
              : o.status === 'active'
              ? eta
                ? `${statusText(o)}${route.distanceKm != null ? ` • ${route.distanceKm} km away` : ''}`
                : 'We will keep this updated'
              : o.status === 'cancelled'
              ? cancelNote(o) + (o.payment === 'wallet' && o.paid
                ? (o.refund?.amount > 0 ? `₹${o.refund.amount} refunded to your wallet` : 'Refunded to your wallet')
                : o.refund?.status === 'processed'
                ? `₹${o.refund.amount} refunded. It reaches your account in 3-5 working days`
                : o.paid
                ? 'Refund arrives in 3-5 working days'
                : o.cancellationCharge > 0
                ? `A cancellation fee of ₹${o.cancellationCharge} applies. It is added to your next ride.`
                : 'No payment was taken')
              : 'Thanks for choosing Aodo'}
          </Text>
          {o.status !== 'cancelled' ? (
            <View style={s.heroSteps} accessibilityLabel={`Step ${Math.min(o.stage + 1, STAGES[o.type].length)} of ${STAGES[o.type].length}`}>
              {STAGES[o.type].map((label, i) => (
                <View key={label} style={[s.heroStep, (o.status === 'completed' || i <= o.stage) && s.heroStepOn]} />
              ))}
            </View>
          ) : null}
        </View>
        )}

        {o.status === 'active' && o.type !== 'service' && (
          <View style={{ marginTop: 14 }}>
            <LiveMap
              from={isRide ? o.pickupLocation : o.storeLocation}
              to={o.dropLocation}
              rider={route.rider || (isRide ? rideDriver || o.driverLocation : null)}
              polyline={isRide && !o.isParcel ? rideMap.polyline : route.polyline}
              stops={isRide ? o.extra?.stops : null}
              cars={isRide && !o.isParcel ? rideMap.cars : null}
              carVehicle={{ name: o.title, image: o.vehicleImage, icon: o.vehicleIcon }}
              delivery={!isRide}
              riderVehicle={!isRide ? { name: 'Delivery partner', icon: 'bike' } : null}
              height={isRide && !o.isParcel ? 250 : 260}
            />
          </View>
        )}
        {o.status === 'active' && o.type !== 'service' && (isRide ? rideDriver || o.driverLocation : route.rider) ? (
          <LocationAge at={isRide ? rideDriver?.at ?? o.driverLocationAt : route.riderAt} />
        ) : null}
        {o.status === 'active' && !isRide && o.type !== 'service' ? <TrackStats o={o} route={route} showPartner={showPartner} /> : null}

        {o.status === 'active' &&
        !!o.otp &&
        ((isRide && o.stage >= 1) || (!isRide && showPartner)) ? (
          <View style={s.otp}>
            <Text style={s.otpLabel}>
              {o.isParcel
                ? 'Pickup code: give it to the driver when they take the parcel'
                : isRide
                ? 'Share this OTP with your driver'
                : 'Share this OTP with the delivery partner on arrival'}
            </Text>
            <Text style={s.otpCode}>{o.otp}</Text>
          </View>
        ) : null}
        {o.status === 'active' && o.isParcel && !!o.deliveryOtp ? (
          <View style={[s.otp, { marginTop: 10 }]}>
            <Text style={s.otpLabel}>Delivery code: tell it to the receiver. The driver needs it to hand over the parcel</Text>
            <Text style={s.otpCode}>{o.deliveryOtp}</Text>
          </View>
        ) : null}

        {showPartner && (
          <View style={{ marginTop: 14 }}>
            {isRide && !o.isParcel ? <RideDriverCard o={o} onCancel={cancel} cancelling={cancelling} /> : <PartnerCard o={o} />}
          </View>
        )}
        {isRide && !o.isParcel && o.status === 'active' && !showPartner && canCancel(o) ? (
          <Press feel onPress={cancel} disabled={cancelling} accessibilityRole="button" style={[s.actionBtn, s.actionDanger, { marginTop: 14 }, cancelling && { opacity: 0.5 }]}>
            <XCircle size={18} color={colors.danger} />
            <Text style={[s.actionText, { color: colors.danger }]}>{cancelling ? 'Please wait...' : 'Cancel ride'}</Text>
          </Press>
        ) : null}

        {o.status !== 'cancelled' && !(isRide && !o.isParcel) && (
          <Section title="Progress">
            <Timeline o={o} />
          </Section>
        )}

        {isRide && !o.isParcel && o.status === 'active' && o.stage === 0 ? null : <Section title={isRide ? (o.isParcel ? 'Parcel' : 'Trip') : 'Order summary'}>
          <View style={s.panel}>
            {isRide ? (
              <>
                <Row k="Pickup" v={o.extra?.pickup} />
                {(o.extra?.stops || []).map((p, i) => (
                  <Row key={`stop-${i}`} k={`Stop ${i + 1}`} v={p.text || 'Selected location'} />
                ))}
                <Row k="Drop" v={o.extra?.drop} />
                {o.isParcel && o.parcel ? (
                  <>
                    <Row k="Parcel" v={[o.parcel.category, o.parcel.weight].filter(Boolean).join(' · ')} />
                    <Row k="Sender" v={`${o.parcel.senderName} · ${o.parcel.senderMobile}`} />
                    <Row k="Receiver" v={`${o.parcel.receiverName} · ${o.parcel.receiverMobile}`} />
                    <Row k="Pays" v={o.parcel.payer === 'receiver' ? 'Receiver, on delivery' : 'Sender'} />
                  </>
                ) : (
                  <Row k="Ride" v={o.extra?.ride} />
                )}
                {o.isOutstation && o.outstation ? (
                  <>
                    <Row k="Trip" v={o.outstation.tripType === 'round_trip' ? `Round trip · ${o.outstation.days} ${o.outstation.days === 1 ? 'day' : 'days'}` : 'One way'} />
                    {o.outstation.returnAt ? <Row k="Return" v={new Date(o.outstation.returnAt).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })} /> : null}
                    <Row k="Passengers" v={String(o.outstation.passengers)} />
                  </>
                ) : null}
              </>
            ) : o.type === 'service' ? (
              <>
                <Row k="Service" v={o.items?.[0]?.name} />
                <Row k="Slot" v={`${o.extra?.date}, ${o.extra?.slot}`} />
              </>
            ) : (
              (o.items ?? []).map(i => (
                <Row key={`${i.id}-${i.free}`} k={`${i.qty} × ${i.name}${i.free ? ' (free)' : ''}`} v={i.free ? 'FREE' : `₹${i.qty * i.price}`} />
              ))
            )}
            {isRide || o.type === 'service' ? (
              <>
                <View style={s.hr} />
                {o.bill.cancellationDue > 0 ? (
                  <>
                    <Row k="Ride fare" v={`₹${o.bill.subtotal}`} />
                    <Row k="Earlier cancellation fee" v={`₹${o.bill.cancellationDue}`} />
                  </>
                ) : null}
                <Row k="Total" v={`₹${o.bill.total}`} bold />
              </>
            ) : null}
            <Row k="Payment" v={cashLabel(o)} />
          </View>
          {!isRide && o.type !== 'service' && o.bill ? (
            <View style={{ marginTop: 12 }}>
              <BillBlock o={o} />
            </View>
          ) : null}
        </Section>}

        {o.status === 'completed' && <RateBlock o={o} onRate={rate} />}
        {canCancel(o) && !(isRide && !o.isParcel) && (
          <Press
            onPress={cancel}
            disabled={cancelling}
            style={[s.cancel, cancelling && { opacity: 0.5 }]}
          >
            <Text style={s.cancelText}>
              {cancelling ? 'Please wait...' : `Cancel ${noun}`}
            </Text>
          </Press>
        )}
      </ScrollView>
      <CancelReasonSheet
        visible={!!reasonAsk}
        reasons={reasonAsk?.list}
        noun={noun}
        onPick={r => { reasonAsk?.resolve(r); setReasonAsk(null); }}
        onClose={() => { reasonAsk?.resolve(null); setReasonAsk(null); }}
      />
    </View>
  );
}
function RateBlock({ o, onRate }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <Section title={o.rating ? 'Thanks for rating!' : o.type === 'ride' && !o.isParcel ? 'How was your ride?' : 'Rate your experience'}>
      <View
        style={[
          s.panel,
          { flexDirection: 'row', justifyContent: 'center', gap: 10 },
        ]}
      >
        {[1, 2, 3, 4, 5].map(n => (
          <Press key={n} disabled={!!o.rating} onPress={() => onRate(n)}>
            <Star
              size={34}
              color={colors.gold}
              fill={n <= o.rating ? colors.gold : 'transparent'}
            />
          </Press>
        ))}
      </View>
    </Section>
  );
}
const Row = ({ k, v, bold, green }) => {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  if (v === undefined || v === null || v === '') return null; // a line with nothing to say is left out
  return (
    <View style={s.row}>
      <Text style={[s.rowK, bold && s.bold]} numberOfLines={2}>
        {k}
      </Text>
      <Text
        style={[s.rowV, bold && s.bold, green && { color: colors.green }]}
        numberOfLines={2}
      >
        {v}
      </Text>
    </View>
  );
};
function BillBlock({ o }) {
  const s = useThemedStyles(makeStyles);
  const b = o.bill;
  const label =
    o.type === 'ride'
      ? 'Ride fare'
      : o.type === 'service'
      ? 'Service charge'
      : 'Item total';
  const delivery = o.type === 'food' || o.type === 'grocery';
  return (
    <View style={s.panel}>
      <Row k={label} v={`₹${b.subtotal}`} />
      {b.visit > 0 && <Row k="Visit fee" v={`₹${b.visit}`} />}
      {delivery && (
        <Row
          k="Delivery fee"
          v={b.delivery ? `₹${b.delivery}` : 'FREE'}
          green={!b.delivery}
        />
      )}
      {b.packaging > 0 && <Row k="Packaging" v={`₹${b.packaging}`} />}
      {b.platformFee > 0 && <Row k="Platform fee" v={`₹${b.platformFee}`} />}
      {b.discount > 0 && (
        <Row k={`Coupon (${b.coupon})`} v={`-₹${b.discount}`} green />
      )}
      {b.tax > 0 && <Row k="Taxes" v={`₹${b.tax}`} />}
      {b.tip > 0 && <Row k="Delivery tip" v={`₹${b.tip}`} />}
      {!!b.roundOff && <Row k="Round off" v={`${b.roundOff < 0 ? '-' : ''}₹${Math.abs(b.roundOff)}`} />}
      <View style={s.hr} />
      <View style={s.totalStrip}>
        <Text style={s.totalLabel}>Total</Text>
        <Text style={s.totalValue}>₹{b.total}</Text>
      </View>
    </View>
  );
}
export function OrderDetailScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { params } = useRoute();
  const insets = useSafeAreaInsets();
  const dialog = useDialog();
  const toast = useToast();
  const { getOrder, rateOrder, loadOrder } = useOrders();
  const { add, clear, count } = useCart();
  const o = getOrder(params?.id);
  // an order line keeps no picture or pack size, so they are looked up in the seller's own catalogue (cached: usually already loaded)
  const menu = useAsync(o?.storeId && o.vertical === 'qc' ? `menu:qc:${o.storeId}` : null, () => getMenu('qc', o.storeId), { enabled: !!o?.storeId && o?.vertical === 'qc' });
  const byId = useMemo(() => new Map((menu.data?.dishes || []).map(d => [d.id, d])), [menu.data]);
  const busy = useRef(false);
  const [reordering, setReordering] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    if (params?.id) {
      loadOrder(params.id, params.type).finally(() => alive && setLoaded(true));
    }
    return () => {
      alive = false;
    };
  }, [params?.id, params?.type, loadOrder]);
  if (!o) {
    if (!loaded && params?.id) {
      return (
        <View style={{ flex: 1, backgroundColor: colors.bg }}>
          <ScreenHeader title="Order details" />
          <View style={{ padding: 16, gap: 12 }}>
            <Skeleton height={80} />
            <Skeleton height={140} />
          </View>
        </View>
      );
    }
    return <NotFound title="Order details" />;
  }
  const reorder = async () => {
    if (busy.current) return;
    busy.current = true;
    setReordering(true);
    try {
      if (count > 0) {
        const ok = await dialog.confirm({
          title: 'Replace your cart?',
          body: `Your cart has ${count} ${
            count === 1 ? 'item' : 'items'
          }. Reordering clears it and adds this order.`,
          confirmLabel: 'Replace cart',
          cancelLabel: 'Keep my cart',
          destructive: true,
        });
        if (!ok) return;
      }
      // The cart belongs to the service Home is on: reordering from Orders while Home sat on Rides or Services would add to no cart at all.
      requestService(o.type === 'grocery' ? 'grocery' : 'food');
      await new Promise(r => setTimeout(r, 60)); // let the cart switch to that service before lines go in
      clear();
      // a free gift came with the order amount, not as a dish the customer chose: it is not added back (it would be charged)
      for (const i of (o.items ?? []).filter(x => x.free !== 'gift')) {
        const line = {
          id: lineId(i),
          itemId: i.itemId,
          variantId: i.variantId,
          addonIds: i.addonIds,
          name: i.name,
          price: i.price,
          image: i.image,
          source: o.type,
          vertical: o.vertical,
          shop: o.title,
          storeId: o.storeId,
        };
        for (let n = 0; n < i.qty; n += 1) {
          await add(line);
        }
      }
      nav.navigate('Cart');
    } catch (e) {
      toast.show(e?.message || 'Could not add these items to your cart.', {
        tone: 'error',
      });
    } finally {
      busy.current = false;
      setReordering(false);
    }
  };
  const rate = async r => {
    try {
      await rateOrder(o.id, r);
    } catch (e) {
      toast.show(e?.message || 'Could not save your rating.', { tone: 'error' });
    }
  };
  const reorderable = o.type === 'food' || o.type === 'grocery';
  const tone = statusColor(o, colors);
  const TypeIcon = TYPE_ICON[o.type] ?? Package;
  const StatusIcon = o.status === 'cancelled' ? XCircle : o.status === 'completed' ? Check : Clock;
  const n = itemCount(o);
  const showFooter = o.status === 'active' || (reorderable && o.status !== 'active');
  if (o.type === 'ride' && !o.isParcel && o.status === 'completed') {
    return <RideCompletedScreen o={o} onRate={rate} />;
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Order details" />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + (showFooter ? 110 : 30) }}
      >
        {/* status hero */}
        <View style={s.dHero}>
          <View style={[s.dHeroIcon, { backgroundColor: tone + '1A' }]}>
            <StatusIcon size={26} color={tone} strokeWidth={2.6} />
          </View>
          <Text style={[s.dHeroStatus, { color: tone }]}>{statusText(o)}</Text>
          {o.status === 'cancelled' && cancelNote(o) ? <Text style={[s.muted, { textAlign: 'center', marginTop: 4 }]}>{cancelNote(o).trim()}</Text> : null}
          <Text style={s.dHeroTitle} numberOfLines={2}>{o.title}</Text>
          <View style={s.dMetaRow}>
            <View style={s.dMeta}>
              <Hash size={12} color={colors.textSecondary} />
              <Text style={s.dMetaText}>{o.code || o.id}</Text>
            </View>
            <View style={s.dMeta}>
              <TypeIcon size={12} color={colors.textSecondary} />
              <Text style={s.dMetaText}>{KIND_LABEL[o.type] ?? 'Order'}</Text>
            </View>
            <View style={s.dMeta}>
              <Clock size={12} color={colors.textSecondary} />
              {/* a ride booked for later is about its pickup time, not the moment it was booked */}
              <Text style={s.dMetaText}>{o.type === 'ride' && o.scheduledFor ? `Pickup ${whenLabel(o.scheduledFor)}` : when(o.createdAt)}</Text>
            </View>
          </View>
        </View>

        {o.type !== 'ride' && (
          <Section title={n > 0 ? `Items (${n})` : 'Items'}>
            <View style={s.panel}>
              {(o.items ?? []).map((i, idx) => (
                <View key={`${i.id}-${idx}`} style={[s.itemRow, idx > 0 && s.itemRowLine]}>
                  <ItemThumb uri={i.image || byId.get(i.itemId)?.image} type={o.type} style={s.dImg} />
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={s.name} numberOfLines={2}>{i.name}</Text>
                    {byId.get(i.itemId)?.unit ? <Text style={s.muted}>{byId.get(i.itemId).unit}</Text> : null}
                    <Text style={s.muted}>{i.free === 'bogo' ? `${i.qty} free with Buy 1 Get 1` : i.free ? `${i.qty} free gift` : `${i.qty} × ₹${i.price}`}</Text>
                  </View>
                  <Text style={[s.name, i.free && { color: colors.green }]}>{i.free ? 'FREE' : `₹${Math.round(i.qty * i.price * 100) / 100}`}</Text>
                </View>
              ))}
            </View>
          </Section>
        )}

        <Section title={o.type === 'ride' ? 'Trip' : 'Delivery address'}>
          <View style={[s.panel, { flexDirection: 'row' }]}>
            <View style={s.dPin}>
              <MapPin size={16} color={colors.primary} />
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              {o.type === 'ride' ? (
                <>
                  <Text style={s.muted}>From {o.extra?.pickup}</Text>
                  {(o.extra?.stops || []).map((p, i) => (
                    <Text key={`stop-${i}`} style={s.muted}>Stop {i + 1}: {p.text || 'Selected location'}</Text>
                  ))}
                  <Text style={s.name}>To {o.extra?.drop}</Text>
                </>
              ) : (
                <>
                  <Text style={s.name}>{o.address?.label ?? 'Delivery address'}</Text>
                  {!!o.address && (
                    <Text style={s.muted}>{formatAddress(o.address)}</Text>
                  )}
                  {!!o.note && <Text style={s.muted}>Note: {o.note}</Text>}
                </>
              )}
            </View>
          </View>
        </Section>

        <Section title="Bill details">
          <BillBlock o={o} />
          <View style={[s.panel, s.dPay]}>
            <View style={s.dPin}>
              <Wallet size={16} color={colors.primary} />
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={s.name}>{cashLabel(o)}</Text>
              <Text style={s.muted}>{payStatus(o)}</Text>
            </View>
          </View>
        </Section>

        {o.status === 'completed' && o.vertical === 'qc' && <OrderReturns orderId={o.id} />}
        {o.status === 'completed' && <RateBlock o={o} onRate={rate} />}
        <Press onPress={() => (o.type === 'ride' ? nav.navigate('TaxiNewTicket', { rideId: o.id, rideTitle: o.title }) : nav.navigate('Help'))} style={s.linkRow} accessibilityRole="button">
          <HelpCircle size={16} color={colors.primary} />
          <Text style={s.link}>{o.type === 'ride' ? 'Need help with this ride?' : 'Need help with this order?'}</Text>
          <ChevronRight size={16} color={colors.primary} />
        </Press>
      </ScrollView>

      {showFooter ? (
        <View style={[s.dFooter, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
          {o.status === 'active' ? (
            <GoldButton
              title="Track order"
              onPress={() => nav.navigate('OrderTracking', { id: o.id, type: o.type })}
            />
          ) : (
            <GoldButton
              title={reordering ? 'Adding items...' : 'Reorder'}
              onPress={reorder}
              disabled={reordering}
            />
          )}
        </View>
      ) : null}
    </View>
  );
}
const makeStyles = colors => StyleSheet.create({
  filters: { marginTop: 14, gap: 10 },
  filterRow: { gap: 8, paddingRight: 8 },
  fChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  fChipSm: { minHeight: 36, paddingHorizontal: 12 },
  fChipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  fChipText: { fontSize: 13, fontWeight: '600', color: colors.text },
  fCount: { minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.chipBg },
  fCountOn: { backgroundColor: 'rgba(255,255,255,0.25)' },
  fCountText: { fontSize: 11, fontWeight: '700', color: colors.textSecondary },
  emptyHalo: { width: 112, height: 112, borderRadius: 56, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  oCard: { backgroundColor: colors.surface, borderRadius: 20, padding: 14, marginTop: 12, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
  oHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  oTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  oStack: { flexDirection: 'row', alignItems: 'center' },
  oMore: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryLight },
  oMoreText: { fontSize: 13, fontWeight: '800', color: colors.primary },
  thumbNone: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryLight },
  oThumb: { width: 52, height: 52, borderRadius: 14, backgroundColor: colors.chipBg, borderWidth: 2, borderColor: colors.surface },
  oThumbIcon: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryLight },
  oMid: { flex: 1 },
  oKind: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  oKindText: { fontSize: 11, fontWeight: '700', color: colors.textSecondary, letterSpacing: 0.4, textTransform: 'uppercase' },
  oTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  oItems: { fontSize: 12, color: colors.textSecondary, marginTop: 3, lineHeight: 17 },
  oPill: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: 120, paddingHorizontal: 9, paddingVertical: 5, borderRadius: radius.pill },
  oPillDot: { width: 6, height: 6, borderRadius: 3 },
  oPillText: { fontSize: 11, fontWeight: '700', flexShrink: 1 },
  oDivider: { height: 1, backgroundColor: colors.borderLight, marginVertical: 12 },
  oBottom: { flexDirection: 'row', alignItems: 'center' },
  oWhen: { fontSize: 12, color: colors.textSecondary, fontWeight: '500' },
  oTotal: { fontSize: 17, fontWeight: '800', color: colors.text, marginTop: 2 },
  oCta: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 36, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: colors.primaryLight },
  oCtaText: { fontSize: 13, fontWeight: '700', color: colors.primary },
  dHero: { backgroundColor: colors.surface, borderRadius: 24, padding: 20, alignItems: 'center', borderWidth: 1, borderColor: colors.borderLight, ...shadow },
  dHeroIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  dHeroStatus: { fontSize: 15, fontWeight: '800', marginTop: 10 },
  dHeroTitle: { fontSize: 20, fontWeight: '800', color: colors.text, marginTop: 4, textAlign: 'center' },
  dMetaRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 14 },
  dMeta: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.chipBg },
  dMetaText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  dImg: { width: 52, height: 52, borderRadius: 14, backgroundColor: colors.chipBg },
  dPin: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  dPay: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  itemRowLine: { borderTopWidth: 1, borderTopColor: colors.borderLight },
  totalStrip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.primaryLight, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 12 },
  totalLabel: { fontSize: 14, fontWeight: '700', color: colors.primary },
  totalValue: { fontSize: 20, fontWeight: '800', color: colors.primary },
  dFooter: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, ...shadow },
  h: { fontSize: 18, fontWeight: '600', color: colors.text, marginTop: 12 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text },
  muted: { fontSize: 12, color: colors.muted, marginTop: 2 },
  bold: { color: colors.text, fontWeight: '600' },
  status: { fontSize: 12, fontWeight: '600' },
  empty: { alignItems: 'center', paddingVertical: 60, paddingHorizontal: 24 },
  tabs: { flexDirection: 'row', gap: 8, marginTop: 14, marginBottom: 4 },
  tabBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tabOn: { backgroundColor: colors.primary, borderColor: colors.blueBright },
  tabText: { fontSize: 13, fontWeight: '600', color: colors.text },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 12,
    marginTop: 10,
    ...shadow,
  },
  typeIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.blueBright + '22',
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveBack: { position: 'absolute', left: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow },
  liveSheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28, ...shadow },
  liveHandle: { width: 44, height: 5, borderRadius: 3 },
  sheetGrab: { alignItems: 'center', justifyContent: 'center', minHeight: 28 },
  sheetPeek: { paddingHorizontal: 16, paddingBottom: 12, gap: 14 },
  sheetTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  sheetSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  sheetOtp: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 52, paddingHorizontal: 14, borderRadius: radius.md, backgroundColor: colors.primaryLight },
  sheetOtpLabel: { flex: 1, fontSize: 13, fontWeight: '600', color: colors.primary },
  sheetOtpCode: { fontSize: 24, fontWeight: '800', letterSpacing: 5, color: colors.text },
  sheetDriver: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight },
  sheetAvatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  sheetPhoto: { position: 'absolute', top: 0, left: 0, width: 56, height: 56 },
  sheetAvatarText: { color: colors.onPrimary, fontSize: 20, fontWeight: '700' },
  sheetNameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sheetName: { flexShrink: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  sheetRate: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  sheetRateText: { fontSize: 12, fontWeight: '700', color: colors.textSecondary },
  sheetPlateRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  sheetPlate: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.sm, borderWidth: 1.5, borderColor: colors.text },
  sheetPlateText: { fontSize: 13, fontWeight: '700', letterSpacing: 0.8, color: colors.text },
  sheetVehicle: { flexShrink: 1, fontSize: 12, color: colors.textSecondary },
  sheetVehicleImg: { width: 60, height: 40, backgroundColor: 'transparent' },
  sheetChat: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.chipBg, borderWidth: 1, borderColor: colors.border },
  chatBadge: { position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: 10, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  chatBadgeText: { fontSize: 11, fontWeight: '800', color: colors.onPrimary },
  sheetCall: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.green },
  sheetMore: { flexGrow: 0, flexShrink: 1 },
  sheetActions: { flexDirection: 'row', gap: 10 },
  liveBody: { paddingHorizontal: 16, paddingBottom: 4, gap: 12 },
  liveTrip: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, borderWidth: 1, borderColor: colors.borderLight },
  liveTripFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  liveFare: { fontSize: 18, fontWeight: '800', color: colors.text },
  busyHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  altCard: { borderWidth: 1.5, borderRadius: radius.lg, padding: 14, marginTop: 12, backgroundColor: colors.surface, gap: 10 },
  altTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  altSub: { fontSize: 13, color: colors.textSecondary },
  altRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  altImg: { width: 72, height: 48, alignItems: 'center', justifyContent: 'center' },
  altName: { fontSize: 15, fontWeight: '700', color: colors.text },
  altMeta: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  altBtn: { minHeight: 44, minWidth: 84, paddingHorizontal: 16, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  altBtnText: { fontSize: 14, fontWeight: '700', color: colors.onPrimary },
  altNote: { fontSize: 12, color: colors.textSecondary },
  altKeep: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  altKeepText: { fontSize: 14, fontWeight: '600', color: colors.textSecondary },
  searchCard: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, ...shadow },
  searchTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  searchHead: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  searchHeadTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  searchSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  spinner: { width: 44, height: 44, borderRadius: 22, borderWidth: 4, borderColor: colors.chipBg, borderTopColor: colors.primary },
  srchRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16 },
  rideLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rideName: { fontSize: 15, fontWeight: '700', color: colors.text },
  rideDivider: { width: 1, alignSelf: 'stretch', marginHorizontal: 12, backgroundColor: colors.border },
  rideRight: { alignItems: 'center', minWidth: 96 },
  tripBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16, minHeight: 48, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.chipBg },
  boostBox: { gap: 12, marginTop: 14, padding: 12, borderRadius: radius.lg, backgroundColor: colors.chipBg },
  boostTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  boostHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  boostRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rideLabel: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, color: colors.textSecondary },
  boostSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  searchTrack: { height: 8, borderRadius: 4, backgroundColor: colors.chipBg, overflow: 'hidden', marginTop: 12 },
  searchSeg: { height: 8, borderRadius: 4, backgroundColor: colors.primary },
  payChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, minHeight: 32, borderRadius: radius.pill, backgroundColor: colors.chipBg },
  payChipText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  tripLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8, color: colors.textSecondary, marginBottom: 2 },
  fareLabel: { fontSize: 14, color: colors.textSecondary },
  fareValue: { fontSize: 28, fontWeight: '700', color: colors.text, marginTop: 2 },
  tripBtn: { minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  tripBtnText: { fontSize: 14, fontWeight: '600', color: colors.text },
  boostChip: { flexGrow: 1, minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  boostChipText: { fontSize: 15, fontWeight: '700', color: colors.onPrimary },
  tripPanel: { marginTop: 14 },
  tripHead: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 10 },
  tripDot: { width: 12, height: 12, borderRadius: 6 },
  tripLine: { width: 2, flex: 1, marginVertical: 4, minHeight: 24 },
  tripPlace: { fontSize: 14, fontWeight: '500', color: colors.text },
  rideRow: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface, borderRadius: radius.lg, padding: 12, marginTop: 10, ...shadow },
  rideImg: { width: 72, height: 52, borderRadius: radius.md, backgroundColor: colors.chipBg, alignItems: 'center', justifyContent: 'center' },
  rideWhen: { fontSize: 12, color: colors.textSecondary },
  rideRoute: { fontSize: 14, fontWeight: '600', color: colors.text, marginTop: 3 },
  rideFare: { fontSize: 16, fontWeight: '700', color: colors.text },
  rideStatus: { fontSize: 12, fontWeight: '600' },
  rcWash: { position: 'absolute', top: 0, left: 0, right: 0, height: 340 },
  rcBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 8 },
  rcBack: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  rcBarTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  rcHero: { alignItems: 'center', paddingTop: 0 },
  rcHalo: { width: 88, height: 88, borderRadius: 44, backgroundColor: colors.greenLight, alignItems: 'center', justifyContent: 'center' },
  rcDash: { position: 'absolute', width: 12, height: 3, borderRadius: 2 },
  rcCheck: { width: 60, height: 60, borderRadius: 30, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' },
  rcTitle: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 10 },
  rcFare: { fontSize: 34, fontWeight: '800', color: colors.text },
  rcPaid: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8, paddingHorizontal: 12, minHeight: 32, borderRadius: radius.pill, backgroundColor: colors.greenLight },
  rcPaidText: { fontSize: 12, fontWeight: '500', color: colors.text },
  rcStats: { flexDirection: 'row', alignItems: 'center', minHeight: 46, borderRadius: radius.xl, backgroundColor: colors.chipBg },
  rcStat: { flex: 0.8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 4 },
  rcStatWide: { flex: 1.6 },
  rcStatSep: { width: 1, height: 22, backgroundColor: colors.border },
  rcStatText: { flexShrink: 1, fontSize: 12, fontWeight: '600', color: colors.text },
  rcCard: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, borderWidth: 1, borderColor: colors.borderLight },
  rcDriver: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rcAvatarWrap: { width: 52, height: 52 },
  rcAvatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  rcAvatarText: { color: colors.onPrimary, fontSize: 20, fontWeight: '700' },
  rcPhoto: { position: 'absolute', top: 0, left: 0, width: 52, height: 52 },
  rcVehicleBadge: { position: 'absolute', right: -3, bottom: -3, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.text, borderWidth: 2, borderColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  rcName: { flexShrink: 1, fontSize: 15, fontWeight: '700', color: colors.text },
  rcRateText: { fontSize: 12, fontWeight: '700', color: colors.textSecondary },
  rcPlate: { alignSelf: 'flex-start', marginTop: 5, paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.md, backgroundColor: colors.chipBg, borderWidth: 1, borderColor: colors.border },
  rcPlateText: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, color: colors.text },
  rcCall: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.chipBg },
  rcHeadRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  rcHead: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  rcDot: { width: 12, height: 12, borderRadius: 6 },
  rcPlace: { fontSize: 14, fontWeight: '600', color: colors.text },
  rcTotal: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 10, marginTop: 6, borderTopWidth: 1, borderTopColor: colors.borderLight },
  rcTotalK: { fontSize: 14, fontWeight: '700', color: colors.text },
  rcTotalV: { fontSize: 16, fontWeight: '800', color: colors.text },
  rcPay: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  rcPayText: { fontSize: 13, color: colors.textSecondary },
  rcRate: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: radius.lg, backgroundColor: colors.primaryLight },
  rcRateIcon: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  rcRateTitle: { fontSize: 13, fontWeight: '700', color: colors.text },
  rcRateSub: { fontSize: 10, color: colors.textSecondary, marginTop: 2 },
  rcStar: { width: 30, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  rcAgain: { minHeight: 48, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  rcAgainText: { fontSize: 15, fontWeight: '700', color: colors.onPrimary },
  rideBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, ...shadow },
  rideBannerIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  rideBannerTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  rideBannerSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  rideBannerFare: { fontSize: 20, fontWeight: '700', color: colors.text },
  driverCard: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, ...shadow },
  driverTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  driverAvatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  driverAvatarText: { color: colors.onPrimary, fontSize: 22, fontWeight: '700' },
  driverName: { fontSize: 17, fontWeight: '700', color: colors.text },
  driverRate: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 },
  driverRateText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  plateRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.borderLight },
  plate: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 2, borderColor: colors.text },
  plateText: { fontSize: 15, fontWeight: '700', letterSpacing: 1, color: colors.text },
  plateSub: { flex: 1, fontSize: 13, color: colors.textSecondary },
  driverActions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  actionBtn: { flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surface },
  actionDanger: { borderColor: colors.danger },
  actionText: { fontSize: 14, fontWeight: '600', color: colors.text },
  tsWrap: { marginTop: 12, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, overflow: 'hidden', ...shadow },
  tsRow: { flexDirection: 'row' },
  tsCell: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 14 },
  tsVal: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 2 },
  tsKey: { fontSize: 11, color: colors.textSecondary },
  tsWait: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
  tsWaitText: { flex: 1, fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  tsAddr: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderTopWidth: 1, borderTopColor: colors.borderLight },
  tsAddrIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  tsAddrText: { fontSize: 13, fontWeight: '600', color: colors.text, marginTop: 1 },
  trackList: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 40 },
  trackBack: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, ...shadow },
  hero: { borderRadius: radius.lg, padding: 16 },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heroIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.22)' },
  heroLabel: { color: colors.onPrimary, opacity: 0.85, fontSize: 12, fontWeight: '600' },
  heroTitle: { color: colors.onPrimary, fontSize: 22, fontWeight: '700', marginTop: 10 },
  heroSub: { color: colors.onPrimary, opacity: 0.9, fontSize: 13, marginTop: 2 },
  heroSteps: { flexDirection: 'row', gap: 4, marginTop: 14 },
  heroStep: { flex: 1, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.3)' },
  heroStepOn: { backgroundColor: colors.onPrimary },
  otp: {
    marginTop: 14,
    backgroundColor: colors.gold + '1A',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.gold + '66',
    alignItems: 'center',
    padding: 14,
  },
  otpLabel: { fontSize: 12, color: colors.muted, textAlign: 'center' },
  otpCode: { fontSize: 32, fontWeight: '700', letterSpacing: 8, color: colors.text },
  partner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    ...shadow,
  },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: colors.onPrimary, fontSize: 20, fontWeight: '700' },
  call: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
  },
  panel: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderLight,
    padding: 16,
    ...shadow,
  },
  dot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotOn: { backgroundColor: colors.green },
  dotNow: { backgroundColor: colors.primary, borderWidth: 4, borderColor: colors.primaryLight },
  bar: { width: 2, height: 22, backgroundColor: colors.border },
  barOn: { backgroundColor: colors.green },
  stepLabel: { fontSize: 14, color: colors.muted, marginLeft: 10, marginTop: 2 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  rowK: { fontSize: 14, color: colors.textSecondary, flex: 1 },
  rowV: { fontSize: 14, color: colors.text, flex: 1, textAlign: 'right' },
  hr: { height: 1, backgroundColor: colors.border, marginVertical: 6 },
  itemRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 16,
    gap: 4,
  },
  link: { color: colors.blueBright, fontWeight: '600', fontSize: 14 },
  cancel: {
    height: 50,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 20,
  },
  cancelText: { color: colors.danger, fontWeight: '600', fontSize: 15 },
});
