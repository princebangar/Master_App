import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Modal, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banknote, Clock, CreditCard, MapPin, Navigation, Package, Store, Timer, X } from 'lucide-react-native';
import { radius, shadows, space, useTheme, verticalColor } from '../theme';
import { etaMinutes, kmLabel } from '../utils/geo';
import { rupees } from '../utils/format';
import AppText from './AppText';
import Badge from './Badge';
import Pressable from './Pressable';
import SwipeDecision from './SwipeDecision';
import { useReducedMotion } from '../utils/motion';
import { ToastOverlay } from '../context/ToastContext';

const OFFER_SECONDS = 60; // the server keeps an offer open this long

const secondsLeft = offer => {
  const t = new Date(offer.offeredAt).getTime();
  if (!Number.isFinite(t)) return OFFER_SECONDS;
  return Math.max(0, OFFER_SECONDS - Math.floor((Date.now() - t) / 1000));
};

/**
 * "New delivery request". Shows what the rider needs to decide: Food / QC, earning, where from and to, distances, time, payment.
 * The 60-second countdown mirrors the server's offer window; at zero the offer is dropped (`onExpire`).
 */
export default function OfferSheet({ offer, busy, onAccept, onReject, onExpire, onIgnore, extraCount = 0 }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [left, setLeft] = useState(() => (offer ? secondsLeft(offer) : OFFER_SECONDS));
  const reduced = useReducedMotion();
  const bar = useRef(new Animated.Value(1)).current; // 1 -> 0 over the time left, on the UI thread (no per-second re-layout)
  useEffect(() => {
    if (!offer) return undefined;
    const remaining = secondsLeft(offer);
    bar.setValue(remaining / OFFER_SECONDS);
    if (reduced) return undefined;
    const run = Animated.timing(bar, { toValue: 0, duration: remaining * 1000, easing: Easing.linear, useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [offer, reduced, bar]);

  useEffect(() => {
    if (!offer) return undefined;
    setLeft(secondsLeft(offer));
    const t = setInterval(() => setLeft(secondsLeft(offer)), 1000);
    return () => clearInterval(t);
  }, [offer]);
  useEffect(() => { if (offer && left <= 0) onExpire?.(offer); }, [left, offer, onExpire]);

  if (!offer) return null;
  const vc = verticalColor(colors, offer.vertical);
  const km = offer.km || {};
  const total = km.total;
  const eta = etaMinutes(total);
  const pct = Math.max(0, Math.min(1, left / OFFER_SECONDS));
  const isQc = offer.vertical === 'qc';
  const urgent = left <= 10;
  const PayIcon = offer.payment.isCod ? Banknote : CreditCard;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => {}} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(5,8,15,0.6)' }}>
        <View style={[{ backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingBottom: insets.bottom + space.lg, overflow: 'hidden', maxHeight: '92%' }, shadows.float]}>
          <View style={{ height: 5, backgroundColor: colors.borderLight }}>
            <Animated.View style={{ height: 5, backgroundColor: urgent ? colors.danger : vc.fg, transformOrigin: 'left', transform: [{ scaleX: reduced ? pct : bar }] }} />
          </View>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: space.xl, paddingTop: space.lg }} showsVerticalScrollIndicator={false} bounces={false}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Badge label={isQc ? 'Quick Commerce' : 'Food'} tone={offer.vertical} icon={isQc ? Package : Store} />
                {offer.isBulk ? <View style={{ marginLeft: space.sm }}><Badge label="BULK" tone="warning" /></View> : null}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <View accessibilityLabel={`${left} seconds left to respond`} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: urgent ? colors.dangerLight : colors.borderLight, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs }}>
                  <Timer size={14} color={urgent ? colors.danger : colors.textSecondary} />
                  <AppText variant="smallStrong" color={urgent ? 'danger' : 'textSecondary'} style={{ marginLeft: space.xs, minWidth: 28, textAlign: 'right' }}>{left}s</AppText>
                </View>
                {onIgnore ? (
                  <Pressable onPress={() => onIgnore(offer)} disabled={Boolean(busy)} accessibilityLabel="Ignore this request and stop the ring" hitSlop={8}
                    style={{ width: 36, height: 36, borderRadius: 18, marginLeft: space.sm, backgroundColor: colors.borderLight, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.5 : 1 }}>
                    <X size={20} color={colors.textSecondary} />
                  </Pressable>
                ) : null}
              </View>
            </View>

            <AppText variant="h1" style={{ marginTop: space.md }}>New delivery request</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', marginTop: space.sm }}>
              <AppText variant="display" color={vc.fg}>{rupees(offer.earning)}</AppText>
              <AppText variant="small" color="textSecondary" style={{ marginLeft: space.sm, marginBottom: space.xs }}>estimated earning</AppText>
            </View>

            <View style={{ marginTop: space.lg, backgroundColor: colors.bg, borderRadius: radius.lg, padding: space.lg }}>
              <Stop color={vc.fg} tint={vc.bg} icon={isQc ? Package : Store} tag={isQc ? 'PICKUP · STORE' : 'PICKUP · RESTAURANT'} title={offer.pickup.name} sub={offer.pickup.address} dist={km.toPickup != null ? `${kmLabel(km.toPickup)} from you` : ''} />
              <View style={{ width: 2, height: space.lg, backgroundColor: colors.border, marginLeft: 17, marginVertical: space.xs }} />
              <Stop color={colors.success} tint={colors.successLight} icon={MapPin} tag="DROP · CUSTOMER" title={offer.drop.name || 'Customer'} sub={offer.drop.address} dist={km.pickupToDrop != null ? `${kmLabel(km.pickupToDrop)} from pickup` : ''} />
            </View>

            <View style={{ flexDirection: 'row', marginTop: space.lg, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, paddingVertical: space.md }}>
              <Stat icon={Navigation} label="Total distance" value={total != null ? kmLabel(total) : '—'} />
              <Stat icon={Clock} label="Est. time" value={eta != null ? `${eta} min` : '—'} />
              <Stat icon={PayIcon} label={offer.payment.isCod ? 'Collect cash' : 'Payment'} value={offer.payment.isCod ? rupees(offer.payment.collect || offer.total) : 'Paid online'} />
            </View>

            <AppText variant="small" color="textSecondary" style={{ marginTop: space.md }}>
              {offer.itemCount} {offer.itemCount === 1 ? 'item' : 'items'} · order {offer.displayId}{extraCount > 0 ? ` · ${extraCount} more waiting` : ''}
            </AppText>

          </ScrollView>
          <View style={{ paddingHorizontal: space.xl }}>
            <View style={{ marginTop: space.lg }}>
              <SwipeDecision acceptTint={vc.fg} busy={busy} onAccept={() => onAccept(offer)} onReject={() => onReject(offer)} />
            </View>
          </View>
        </View>
      </View>
      <ToastOverlay />
    </Modal>
  );
}

function Stop({ icon: Icon, color, tint, tag, title, sub, dist }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: tint, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
        <Icon size={18} color={color} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText variant="caption" color="textMuted">{tag}</AppText>
        <AppText variant="bodyStrong" numberOfLines={1}>{title}</AppText>
        {sub ? <AppText variant="small" color="textSecondary" numberOfLines={2}>{sub}</AppText> : null}
        {dist ? <AppText variant="smallStrong" color={color} style={{ marginTop: 2 }}>{dist}</AppText> : null}
      </View>
    </View>
  );
}

function Stat({ icon: Icon, label, value }) {
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1, alignItems: 'center', paddingHorizontal: space.xs }}>
      <Icon size={18} color={colors.textMuted} />
      <AppText variant="bodyStrong" style={{ marginTop: space.xs }} numberOfLines={1}>{value}</AppText>
      <AppText variant="caption" color="textMuted" numberOfLines={1}>{label.toUpperCase()}</AppText>
    </View>
  );
}
