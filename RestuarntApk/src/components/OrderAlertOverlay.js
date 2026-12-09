import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, AppState, Easing, Modal, StyleSheet, TouchableOpacity, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { BellRing, ChefHat, Eye, VolumeX, X } from 'lucide-react-native';
import AppText from './AppText';
import { useRestaurant } from '../context/RestaurantContext';
import { useToast, ToastOverlay } from '../context/ToastContext';
import { orderAlert } from '../utils/orderAlert';
import { useHeaderGradient } from '../utils/headerGradient';
import { useMint } from './InvKit';

const money = n => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

/**
 * The full-screen alert for a new order. It opens over the whole app (and over the lock screen, when the phone was locked), the phone
 * rings until the owner acts, and the owner can Accept, View the order, or Close. It shows whether the app was open, in the background,
 * or completely closed: the native side (OrderMessagingService) rings and opens the app, and this reads the order it left.
 * Several orders at once queue up; closing one shows the next.
 */
export default function OrderAlertOverlay({ onNavigate }) {
  const { showToast } = useToast();
  const { orders, acceptOrder, reloadDashboard, isSoundAlertEnabled, setIsSoundAlertEnabled } = useRestaurant();
  const gradient = useHeaderGradient();
  const M = useMint();
  const [queue, setQueue] = useState([]);
  const [muted, setMuted] = useState(false);
  const [busy, setBusy] = useState(false);
  const seen = useRef(new Set());
  const ringOn = useRef(isSoundAlertEnabled);
  ringOn.current = isSoundAlertEnabled;
  const synced = useRef(false);

  // The Settings switch lives on the phone (so it also holds when the app is closed): read it once, then keep it written.
  useEffect(() => {
    let alive = true;
    orderAlert.getRingEnabled().then(v => { if (alive) { setIsSoundAlertEnabled(v); synced.current = true; } });
    return () => { alive = false; };
  }, [setIsSoundAlertEnabled]);
  useEffect(() => { if (synced.current) orderAlert.setRingEnabled(isSoundAlertEnabled); }, [isSoundAlertEnabled]);

  // "Accept" / "View" pressed on the floating card or in the notification: the order waits here until the list has it.
  const [pending, setPending] = useState(null); // { orderId }
  const answered = useRef(new Set());
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;

  const add = useCallback(a => {
    if (a?.kind === 'job') return; // a worker's job: screens/worker/useWorkerJobs
    const key = a?.orderMongoId || a?.orderId;
    if (key && a.action) {
      if (answered.current.has(`${key}:${a.action}`)) return; // told twice (opened and read from the store)
      answered.current.add(`${key}:${a.action}`);
      seen.current.add(key);
      setQueue(q => q.filter(x => (x.orderMongoId || x.orderId) !== key));
      orderAlert.stopRinging();
      if (a.action === 'accept') setPending({ orderId: a.orderId });
      else navigateRef.current?.('orders', `alert:${Date.now()}`);
      reloadDashboard?.().catch?.(() => {});
      return;
    }
    if (!key || seen.current.has(key)) return; // the same order told twice is one alert
    seen.current.add(key);
    setMuted(false);
    setQueue(q => [...q, a]);
    if (ringOn.current) orderAlert.startRinging();
    reloadDashboard?.().catch?.(() => {});
  }, [reloadDashboard]);

  // Orders that arrived while the app was closed, orders that arrive now, and the app coming back to the front.
  // (A worker's job alerts never reach here: this screen belongs to a restaurant or store.)
  useEffect(() => {
    orderAlert.consume().then(list => list.forEach(add));
    const off = orderAlert.subscribe(add);
    const sub = AppState.addEventListener('change', st => { if (st === 'active') orderAlert.consume().then(list => list.forEach(add)); });
    return () => { off(); sub.remove(); };
  }, [add]);

  // Accept it once, as soon as the list shows it still waiting; say so when it no longer is.
  useEffect(() => {
    if (!pending) return undefined;
    const o = orders.find(x => x.id === pending.orderId);
    if (!o) {
      const t = setTimeout(() => {
        setPending(null);
        showToast({ type: 'warning', title: 'Order not found', message: `Open Orders to check #${pending.orderId}.`, duration: 5000 });
        navigateRef.current?.('orders');
      }, 15000);
      return () => clearTimeout(t);
    }
    setPending(null);
    if (o.orderStatus === 'new') Promise.resolve(acceptOrder(o.id)).catch(() => {}); // a refusal is shown by acceptOrder itself
    else showToast({ type: 'info', title: 'Order no longer waiting', message: `#${pending.orderId} was already handled.`, duration: 4000 });
    navigateRef.current?.('orders');
    return undefined;
  }, [pending, orders, acceptOrder, showToast]);

  // An alert for an order that is no longer waiting (the customer cancelled, or it was taken another way) must not keep ringing.
  useEffect(() => {
    if (!queue.length) return;
    const gone = queue.filter(a => {
      const o = orders.find(x => x.id === a.orderId);
      return o && o.orderStatus !== 'new';
    });
    if (!gone.length) return;
    setQueue(q => q.filter(a => !gone.includes(a)));
    if (gone.length >= queue.length) orderAlert.stopRinging();
  }, [orders, queue]);

  const current = queue[0];
  const order = useMemo(() => (current ? orders.find(o => o.id === current.orderId) : null), [orders, current]);
  const canAccept = !!order && order.orderStatus === 'new';
  const more = queue.length - 1;

  // The ring pulses as a visual cue too.
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!current) return undefined;
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1400, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    pulse.setValue(0);
    loop.start();
    return () => loop.stop();
  }, [current, pulse]);

  const next = () => {
    setQueue(q => q.slice(1));
    setMuted(false);
    if (queue.length <= 1) orderAlert.stopRinging();
  };
  const close = () => next();
  const mute = () => { orderAlert.stopRinging(); setMuted(true); };
  const view = () => { next(); onNavigate?.('orders', `alert:${Date.now()}`); };
  const accept = async () => {
    if (!order || busy) return;
    setBusy(true);
    try { await acceptOrder(order.id); } finally { setBusy(false); }
    next();
    onNavigate?.('orders');
  };

  if (!current) return null;
  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.1] });
  const ringOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });
  const itemCount = Number(current.itemCount) || (order ? (order.items || []).reduce((n, i) => n + (i.qty || 0), 0) : 0);
  const total = current.total !== '' && current.total != null ? current.total : order?.totalAmount;

  return (
    <Modal visible transparent={false} animationType="fade" statusBarTranslucent onRequestClose={close}>
      <LinearGradient colors={[gradient[0], gradient[1]]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.screen}>
        <TouchableOpacity style={s.close} onPress={close} accessibilityRole="button" accessibilityLabel="Close alert" hitSlop={10}>
          <X color="#FFFFFF" size={22} />
        </TouchableOpacity>

        <View style={s.center}>
          <View style={s.bellWrap}>
            {!muted && <Animated.View style={[s.pulse, { transform: [{ scale: ringScale }], opacity: ringOpacity }]} />}
            <View style={s.bell}><BellRing color={M.deep} size={44} strokeWidth={2.2} /></View>
          </View>

          <AppText style={s.title}>{order?.bulk ? 'New bulk order!' : 'New order!'}</AppText>
          <AppText style={s.id}>{`#${current.orderId || ''}`}</AppText>
          <View style={s.facts}>
            {itemCount > 0 && <View style={s.fact}><AppText style={s.factText}>{`${itemCount} ${itemCount === 1 ? 'item' : 'items'}`}</AppText></View>}
            {total !== undefined && total !== '' && <View style={s.fact}><AppText style={s.factText}>{money(total)}</AppText></View>}
            {!!current.customerName && <View style={s.fact}><AppText style={s.factText} numberOfLines={1}>{current.customerName}</AppText></View>}
          </View>

          {order && (order.items || []).length > 0 && (
            <View style={s.items}>
              {order.items.slice(0, 3).map((it, i) => <AppText key={i} style={s.itemLine} numberOfLines={1}>{`${it.qty} × ${it.name}`}</AppText>)}
              {order.items.length > 3 && <AppText style={s.itemLine}>{`+${order.items.length - 3} more`}</AppText>}
            </View>
          )}
          {more > 0 && <AppText style={s.more}>{`${more} more new ${more === 1 ? 'order' : 'orders'} waiting`}</AppText>}
        </View>

        <View style={s.bottom}>
          {canAccept && (
            <TouchableOpacity style={[s.btn, s.accept, busy && { opacity: 0.7 }]} onPress={accept} disabled={busy} activeOpacity={0.9} accessibilityRole="button" accessibilityLabel="Accept order">
              {busy ? <ActivityIndicator color={M.deep} /> : <ChefHat color={M.deep} size={20} />}
              <AppText style={[s.acceptText, { color: M.deep }]}>Accept order</AppText>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={[s.btn, s.view]} onPress={view} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="View order">
            <Eye color="#FFFFFF" size={19} />
            <AppText style={s.viewText}>View order</AppText>
          </TouchableOpacity>
          <View style={s.row}>
            {!muted ? (
              <TouchableOpacity style={s.ghost} onPress={mute} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Stop ringing">
                <VolumeX color="#FFFFFF" size={17} />
                <AppText style={s.ghostText}>Stop ringing</AppText>
              </TouchableOpacity>
            ) : <View style={s.ghost}><AppText style={s.ghostText}>Ringing stopped</AppText></View>}
            <TouchableOpacity style={s.ghost} onPress={close} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Close">
              <X color="#FFFFFF" size={17} />
              <AppText style={s.ghostText}>Close</AppText>
            </TouchableOpacity>
          </View>
        </View>
        <ToastOverlay />
      </LinearGradient>
    </Modal>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 24, paddingTop: 54, paddingBottom: 28 },
  close: { alignSelf: 'flex-end', width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  bellWrap: { width: 120, height: 120, alignItems: 'center', justifyContent: 'center' },
  pulse: { position: 'absolute', width: 120, height: 120, borderRadius: 60, backgroundColor: '#FFFFFF' },
  bell: { width: 104, height: 104, borderRadius: 52, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  title: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginTop: 28, letterSpacing: -0.5 },
  id: { color: 'rgba(255,255,255,0.85)', fontSize: 15, fontWeight: '700', marginTop: 6 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 16 },
  fact: { backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 7, maxWidth: 220 },
  factText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  items: { marginTop: 18, alignItems: 'center', gap: 4 },
  itemLine: { color: 'rgba(255,255,255,0.88)', fontSize: 13.5, fontWeight: '600' },
  more: { color: '#FDE68A', fontSize: 12.5, fontWeight: '800', marginTop: 16 },
  bottom: { gap: 12 },
  btn: { height: 54, borderRadius: 27, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  accept: { backgroundColor: '#FFFFFF' },
  acceptText: { color: '#0B5D3B', fontSize: 16, fontWeight: '800' },
  view: { backgroundColor: 'rgba(255,255,255,0.16)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' },
  viewText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  row: { flexDirection: 'row', gap: 12 },
  ghost: { flex: 1, height: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  ghostText: { color: 'rgba(255,255,255,0.9)', fontSize: 13, fontWeight: '700' },
});
