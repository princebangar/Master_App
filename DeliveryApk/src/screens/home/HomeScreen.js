import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, ScrollView, StyleSheet, View } from 'react-native';
import FocusedStatusBar from '../../components/FocusedStatusBar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { ChevronRight, Gift, MapPinOff, Package, Power, Radio, Store, Wallet } from 'lucide-react-native';
import { radius, shadows, space, useTheme, verticalColor } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useDuty } from '../../context/DutyContext';
import { useJobs } from '../../context/JobContext';
import { useToast } from '../../context/ToastContext';
import { useAppConfig } from '../../context/AppConfigContext';
import ThemeToggle from '../../components/ThemeToggle';
import NotificationBell from '../../components/NotificationBell';
import { greeting, initials, rupees, timeLabel } from '../../utils/format';
import { fetchTrips } from '../../api/rider';
import { mapTrip } from '../../api/mappers';
import { eachVertical } from '../profile/profileKit';
import AppText from '../../components/AppText';
import CountUp from '../../components/CountUp';
import { useReducedMotion } from '../../utils/motion';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import LiveMap from '../../components/LiveMap';
import DutySwitch from '../../components/DutySwitch';
import Pressable from '../../components/Pressable';
import { Skeleton } from '../../components/States';
import { VERTICALS } from '../../config';
import RidesCard from './RidesCard';
import ReturnPickupsCard from './ReturnPickupsCard';

/**
 * Home: the live map with the rider's dot, the Online / Offline control, which businesses (Food / QC) they take requests from,
 * today's earnings and orders, a delivery in progress, and the Refer & Earn banner. New requests pop up as a sheet on top of
 * any screen (components/DutyOverlays).
 */
export default function HomeScreen({ navigation }) {
  const { colors, headerGradient, isDark } = useTheme();
  const { tagline } = useAppConfig();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { profile, verticals, enabledVerticals, setEnabled, linkNote, features } = useAuth();
  const { isOnline, toggling, goOnline, goOffline: dutyGoOffline, gps, position, today, active, offers, syncAvailability, reloadToday } = useDuty();
  const jobs = useJobs();
  const ridesOnline = Boolean(jobs.enabled && jobs.isOnline);
  // One "offline" for the whole app: the rider who slides offline here is offline for rides and parcels too (they used to stay online, and requests
  // kept ringing while the top of the screen said OFFLINE). A ride in hand is never dropped: the rides side stays on until it is finished.
  const goOffline = useCallback(async () => {
    const r = await dutyGoOffline();
    if (ridesOnline && !jobs.active) await jobs.goOffline();
    return r;
  }, [dutyGoOffline, ridesOnline, jobs]);

  const name = (profile?.name || 'Partner').split(' ')[0];
  const [open, setOpen] = useState(false); // the card's extra rows (order type, refer)
  const [cardH, setCardH] = useState(0);
  const shown = verticals.filter(v => enabledVerticals.includes(v)); // only businesses that are linked AND switched on get a tile
  const recent = useRecent(shown, open);

  const toggleVertical = async v => {
    const on = !enabledVerticals.includes(v);
    if (!on && enabledVerticals.length === 1) { toast({ type: 'warning', title: 'Keep one on', message: 'At least one order type must stay on. Go offline to stop requests.' }); return; }
    await setEnabled(v, on);
    const next = on ? [...enabledVerticals, v] : enabledVerticals.filter(x => x !== v);
    syncAvailability(next);
  };

  useEffect(() => { reloadToday(); }, [reloadToday]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <FocusedStatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      {/* The map fills the whole screen; the top bar and the card below float over it. */}
      <LiveMap
        style={StyleSheet.absoluteFill}
        rider={position}
        recenterBottom={cardH + space.md * 2}
        fitPadding={{ top: insets.top + 120, bottom: cardH + space.xl * 2, left: 50, right: 50 }} // clear of the top bar and the card
        markers={active ? [
          active.pickup.point && { id: 'p', ...active.pickup.point, kind: 'pickup' },
          active.drop.point && { id: 'd', ...active.drop.point, kind: 'drop' },
        ].filter(Boolean) : []}
      />
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0, paddingTop: insets.top + space.sm, paddingHorizontal: space.lg }}>
        <LinearGradient colors={headerGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[{ flexDirection: 'row', alignItems: 'center', borderRadius: radius.xl, padding: space.sm, paddingRight: space.sm }, shadows.float]}>
          <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center' }}>
            <AppText variant="bodyStrong" color="#FFFFFF">{initials(profile?.name)}</AppText>
          </View>
          <View style={{ flex: 1, marginHorizontal: space.sm }}>
            <AppText variant="caption" color="rgba(255,255,255,0.75)" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{tagline || short(greeting())}</AppText>
            <AppText variant="h3" color="#FFFFFF" numberOfLines={1}>{name}</AppText>
          </View>
          <StatusPill isOnline={isOnline} ridesOnline={ridesOnline} />
          <ThemeToggle style={{ marginLeft: space.xs }} />
          <NotificationBell style={{ marginLeft: space.xs }} />
        </LinearGradient>
        {gps === 'off' ? (
          <View style={{ marginTop: space.sm, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.warningLight, borderRadius: radius.md, padding: space.md }}>
            <MapPinOff size={18} color={colors.warning} />
            <AppText variant="smallStrong" style={{ flex: 1, marginLeft: space.sm }}>Location is not available. Turn on GPS and allow location, or you will not get requests.</AppText>
          </View>
        ) : null}
      </View>

      {/* A small card over the map's bottom: go online / the delivery in progress, and today's numbers. The handle opens the rest. */}
      <View
        onLayout={e => setCardH(e.nativeEvent.layout.height)}
        style={[{ position: 'absolute', left: space.md, right: space.md, bottom: space.md, maxHeight: '62%', backgroundColor: colors.surface, borderRadius: radius.xl }, shadows.float]}
      >
        <Pressable accessibilityLabel={open ? 'Show less' : 'Show more'} onPress={() => setOpen(o => !o)} hitSlop={10} style={{ alignItems: 'center', paddingTop: space.sm, paddingBottom: space.xs }}>
          <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border }} />
        </Pressable>
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.lg }} showsVerticalScrollIndicator={false} bounces={false}>
          {active ? <ActiveCard order={active} onPress={() => navigation.navigate('ActiveDelivery')} /> : <DutyControl isOnline={isOnline} toggling={toggling} onGoOnline={goOnline} onGoOffline={goOffline} waiting={offers.length === 0} />}
          <RidesCard navigation={navigation} />
          <ReturnPickupsCard navigation={navigation} />

          <AppText variant="caption" color="textMuted" style={{ marginTop: space.md, marginBottom: space.xs }}>TODAY</AppText>
          <View style={{ flexDirection: 'row' }}>
            <MiniStat icon={Wallet} label="Earnings" value={today.loaded ? rupees(today.earnings) : null} amount={today.loaded ? today.earnings : null} style={{ marginRight: space.sm }} />
            <MiniStat icon={Package} label="Orders" value={today.loaded ? String(today.orders) : null} />
          </View>
          {shown.length > 1 ? (
            <View style={{ flexDirection: 'row', marginTop: space.sm }}>
              {shown.map((v, i) => <VerticalTile key={v} vertical={v} stat={today.byVertical?.[v]} loaded={today.loaded} style={{ marginRight: i === 0 ? space.sm : 0 }} />)}
            </View>
          ) : null}

          {open ? (
            <View>
              <RecentDeliveries state={recent.state} trips={recent.trips} showTag={shown.length > 1} onRetry={recent.reload} onAll={() => navigation.navigate('History')} />

              <AppText variant="caption" color="textMuted" style={{ marginTop: space.lg, marginBottom: space.sm }}>ORDER TYPE</AppText>
              <View style={{ flexDirection: 'row' }}>
                {['food', 'qc'].filter(v => features[v] !== false).map((v, i) => ( // a business switched off (Master > Feature flags) is not offered
                  <VerticalChip key={v} vertical={v} has={verticals.includes(v)} on={enabledVerticals.includes(v)} note={linkNote[v]} onPress={() => toggleVertical(v)} style={{ marginRight: i === 0 ? space.md : 0 }} />
                ))}
              </View>

              <Pressable accessibilityLabel="Refer and earn" onPress={() => navigation.navigate('Referral')} style={{ marginTop: space.lg }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.primaryLight, borderRadius: radius.lg, padding: space.lg }}>
                  <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}><Gift size={22} color={colors.white} /></View>
                  <View style={{ flex: 1, marginHorizontal: space.md }}>
                    <AppText variant="bodyStrong">Refer & Earn</AppText>
                    <AppText variant="small" color="textSecondary">Invite riders and earn a reward for each one who joins.</AppText>
                  </View>
                  <ChevronRight size={20} color={colors.primary} />
                </View>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
      </View>
    </View>
  );
}

function StatusPill({ isOnline: dutyOnline, ridesOnline }) {
  const { colors } = useTheme();
  const isOnline = dutyOnline || ridesOnline; // online for anything: requests can reach the rider
  const label = !isOnline ? 'OFFLINE' : dutyOnline ? 'ONLINE' : 'ONLINE · RIDES';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: isOnline ? colors.successLight : colors.borderLight, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs + 2 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: isOnline ? colors.success : colors.textMuted, marginRight: space.xs + 2 }} />
      <AppText variant="caption" color={isOnline ? 'success' : 'textMuted'}>{label}</AppText>
    </View>
  );
}

function DutyControl({ isOnline, toggling, onGoOnline, onGoOffline, waiting }) {
  const { colors } = useTheme();
  const pulse = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();
  const fade = useRef(new Animated.Value(1)).current; // the card's content eases in when going online / offline
  useEffect(() => {
    if (reduced) { fade.setValue(1); return; }
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 220, useNativeDriver: true }).start();
  }, [isOnline, reduced, fade]);
  useEffect(() => {
    if (!isOnline || reduced) { pulse.setValue(0); return undefined; }
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1600, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [isOnline, reduced, pulse]);

  if (!isOnline) {
    return (
      <Animated.View style={{ opacity: fade }}>
        <AppText variant="h3">Ready to deliver?</AppText>
        <AppText variant="small" color="textSecondary" style={{ marginTop: space.xxs, marginBottom: space.md }}>Go online to get Food and Quick Commerce requests near you.</AppText>
        <DutySwitch online={false} busy={toggling} onGoOnline={onGoOnline} onGoOffline={onGoOffline} />
      </Animated.View>
    );
  }
  return (
    <Animated.View style={{ opacity: fade }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.md }}>
      <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
        <Animated.View style={{ position: 'absolute', width: 44, height: 44, borderRadius: 22, backgroundColor: colors.success, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1.4] }) }] }} />
        <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.successLight, alignItems: 'center', justifyContent: 'center' }}><Radio size={18} color={colors.success} /></View>
      </View>
      <View style={{ flex: 1, marginHorizontal: space.md }}>
        <AppText variant="bodyStrong" numberOfLines={1}>{waiting ? 'Looking for orders…' : 'New request!'}</AppText>
        <AppText variant="small" color="textSecondary" numberOfLines={2}>We will alert you when a request arrives.</AppText>
      </View>
    </View>
    <DutySwitch online busy={toggling} onGoOnline={onGoOnline} onGoOffline={onGoOffline} />
    </Animated.View>
  );
}

function ActiveCard({ order, onPress }) {
  const { colors } = useTheme();
  const vc = verticalColor(colors, order.vertical);
  const label = { to_pickup: `Go to ${order.vertical === 'qc' ? 'store' : 'restaurant'}`, at_pickup: 'Pick up the order', to_drop: 'Deliver to customer', at_drop: 'Hand over to customer' }[order.step] || 'In progress';
  return (
    <Pressable onPress={onPress} accessibilityLabel="Open the delivery in progress">
      <View style={{ backgroundColor: vc.bg, borderRadius: radius.lg, padding: space.lg, borderWidth: 1.5, borderColor: vc.fg }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Badge label={order.vertical === 'qc' ? 'Quick Commerce' : 'Food'} tone={order.vertical} icon={order.vertical === 'qc' ? Package : Store} />
          <AppText variant="smallStrong" color={vc.fg}>{order.displayId}</AppText>
        </View>
        <AppText variant="h2" style={{ marginTop: space.md }}>{label}</AppText>
        <AppText variant="small" color="textSecondary" numberOfLines={2}>{order.step === 'to_drop' || order.step === 'at_drop' ? order.drop.address : order.pickup.name}</AppText>
        <View style={{ marginTop: space.md }}><Button title="Open delivery" tint={vc.fg} onPress={onPress} /></View>
      </View>
    </Pressable>
  );
}

function VerticalChip({ vertical, has, on, note, onPress, style }) {
  const { colors } = useTheme();
  const vc = verticalColor(colors, vertical);
  const Icon = vertical === 'qc' ? Package : Store;
  const reason = !has ? (note === 'pending' ? 'Approval pending' : note === 'rejected' ? 'Not approved' : 'Not registered') : '';
  return (
    <Pressable
      disabled={!has}
      onPress={onPress}
      accessibilityLabel={`${VERTICALS[vertical].label} requests ${on ? 'on' : 'off'}`}
      accessibilityState={{ selected: on, disabled: !has }}
      style={[{ flex: 1, minHeight: 64, borderRadius: radius.lg, padding: space.md, borderWidth: 1.5, borderColor: has && on ? vc.fg : colors.border, backgroundColor: has && on ? vc.bg : colors.cardBg }, style]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Icon size={18} color={has && on ? vc.fg : colors.textMuted} />
        <AppText variant="bodyStrong" color={has && on ? vc.fg : 'textSecondary'} style={{ marginLeft: space.sm }}>{vertical === 'qc' ? 'Grocery / QC' : 'Food'}</AppText>
      </View>
      <AppText variant="small" color="textSecondary" style={{ marginTop: space.xs }}>{reason || (on ? 'Taking requests' : 'Paused')}</AppText>
    </Pressable>
  );
}

/** A compact number tile: icon, value and label on one row. */
function MiniStat({ icon: Icon, label, value, amount, style }) {
  const { colors } = useTheme();
  return (
    <View style={[{ flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.bg, borderRadius: radius.lg, padding: space.md }, style]}>
      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}><Icon size={17} color={colors.primary} /></View>
      <View style={{ flex: 1, marginLeft: space.sm }}>
        {value == null ? <Skeleton width={56} height={18} /> : amount != null ? <CountUp value={amount} format={rupees} variant="h3" numberOfLines={1} /> : <AppText variant="h3" numberOfLines={1}>{value}</AppText>}
        <AppText variant="caption" color="textSecondary" numberOfLines={1}>{label}</AppText>
      </View>
    </View>
  );
}

/** Per-business tile: earnings and orders for today in the business colour. A business that did not answer shows a dash. */
function VerticalTile({ vertical, stat, loaded, style }) {
  const { colors } = useTheme();
  const vc = verticalColor(colors, vertical);
  const Icon = vertical === 'qc' ? Package : Store;
  return (
    <View style={[{ flex: 1, backgroundColor: vc.bg, borderRadius: radius.lg, padding: space.md }, style]}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Icon size={14} color={vc.fg} />
        <AppText variant="caption" color={vc.fg} style={{ marginLeft: space.xs }}>{vertical === 'qc' ? 'GROCERY / QC' : 'FOOD'}</AppText>
      </View>
      {!loaded ? <Skeleton width={64} height={16} style={{ marginTop: space.xs }} /> : (
        <AppText variant="bodyStrong" numberOfLines={1} style={{ marginTop: space.xs }}>
          {stat ? rupees(stat.earnings) : '—'}
          <AppText variant="small" color="textSecondary">{stat ? `  ·  ${stat.orders} ${stat.orders === 1 ? 'order' : 'orders'}` : ''}</AppText>
        </AppText>
      )}
    </View>
  );
}

/** Last completed deliveries, fetched when the card is first opened. Each business is read on its own. */
function useRecent(shown, open) {
  const [state, setState] = useState('idle'); // 'idle' | 'loading' | 'ready' | 'error'
  const [trips, setTrips] = useState([]);
  const live = useRef(true);
  const loadedKey = useRef(null);
  const key = shown.join();
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const reload = useCallback(async () => {
    setState('loading');
    const tr = await eachVertical(shown, v => fetchTrips(v, { status: 'completed', limit: 3 }));
    if (!live.current) return;
    const rows = [];
    tr.forEach(r => { if (r.ok) (r.value?.trips || []).forEach(t => rows.push(mapTrip(t, r.v))); });
    rows.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
    setTrips(rows.slice(0, 3));
    setState(tr.length && tr.every(r => !r.ok) ? 'error' : 'ready'); // one business failing still shows the other's rows
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (open && shown.length && loadedKey.current !== key) { loadedKey.current = key; reload(); }
  }, [open, key, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, trips, reload };
}

function RecentDeliveries({ state, trips, showTag, onRetry, onAll }) {
  const { colors } = useTheme();
  return (
    <View style={{ marginTop: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm }}>
        <AppText variant="caption" color="textMuted">RECENT DELIVERIES</AppText>
        <Pressable accessibilityLabel="See all deliveries" onPress={onAll} hitSlop={10}><AppText variant="smallStrong" color="primary">View all</AppText></Pressable>
      </View>
      {state === 'idle' || state === 'loading' ? (
        <View><Skeleton height={44} r={radius.md} style={{ marginBottom: space.xs }} /><Skeleton height={44} r={radius.md} /></View>
      ) : state === 'error' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.bg, borderRadius: radius.md, padding: space.md }}>
          <AppText variant="small" color="textSecondary" style={{ flex: 1 }}>Could not load recent deliveries.</AppText>
          <Pressable accessibilityLabel="Retry" onPress={onRetry} hitSlop={10}><AppText variant="smallStrong" color="primary">Retry</AppText></Pressable>
        </View>
      ) : !trips.length ? (
        <AppText variant="small" color="textSecondary">No completed deliveries yet.</AppText>
      ) : trips.map(t => (
        <View key={t.key} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }}>
          <View style={{ flex: 1, marginRight: space.sm }}>
            <AppText variant="bodyStrong" numberOfLines={1}>{t.place || t.displayId || 'Delivery'}</AppText>
            <AppText variant="small" color="textSecondary" numberOfLines={1}>{showTag ? `${t.vertical === 'qc' ? 'Grocery / QC' : 'Food'}  ·  ` : ''}{t.at ? timeLabel(t.at) : ''}</AppText>
          </View>
          <AppText variant="bodyStrong" color="success">{rupees(t.earning)}</AppText>
        </View>
      ))}
    </View>
  );
}

// "Good afternoon" is too wide for the top bar beside the status pill and two round buttons: show "Afternoon".
const short = g => { const w = String(g).replace(/^Good /, ''); return w.charAt(0).toUpperCase() + w.slice(1); };
