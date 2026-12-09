import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
} from 'react-native-reanimated';
import {
  MapPin,
  Tag,
  ChevronRight,
  Check,
  Percent,
  X,
  Wallet,
  Smartphone,
  Banknote,
  Circle,
  AlertCircle,
  TicketPercent,
  DoorOpen,
  BellOff,
  Phone,
  Receipt,
  Heart,
  CreditCard,
  ShieldCheck,
  House,
  ArrowLeft,
  Info,
} from 'lucide-react-native';
import { useTheme, useThemedStyles, radius, shadow } from '../theme';
import { goToTab, resetOverTabs } from '../navigation/ref';
import { requestService } from '../navigation/activeService';
import Field from '../components/Field';
import Press from '../components/Pressable';
import { Confetti } from '../components/Premium';
import { ScreenHeader, GoldButton } from '../components/Common';
import PageHeader from '../components/PageHeader';
import LinearGradient from 'react-native-linear-gradient';
import { paymentLabel } from '../components/Checkout';
import { FreebieRow } from '../components/CartParts';
import { Skeleton, EmptyState, ErrorState } from '../components/Kit';
import { useCart } from '../navigation/CartContext';
import { useAddresses, formatAddress } from '../navigation/AddressContext';
import { useOrders } from '../navigation/OrdersContext';
import { useWallet } from '../navigation/WalletContext';
import { useWalletEnabled } from '../navigation/AppConfigContext';
import UnavailableNotice from '../components/UnavailableNotice';
import { useAuth } from '../navigation/AuthContext';
import { useAsync, dropCache } from '../hooks/useAsync';
import { useCodLimit } from '../hooks/useFreeDelivery';
import { useQuote } from '../hooks/useQuote';
import {
  listOffers,
  paymentMethods,
  placeOrder,
  getOrder,
} from '../api/commerce';
import { newIdempotencyKey } from '../api/client';
import { payOnline } from '../utils/payOnline';
import { couponError } from '../utils/pricing';
import { haptic } from '../utils/haptics';

const NOTES = [
  { text: 'Leave at door', Icon: DoorOpen },
  { text: "Don't ring the bell", Icon: BellOff },
  { text: 'Call on arrival', Icon: Phone },
];

// A section with a small tinted icon beside its title.
function Section({ title, Icon, right, first, children }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={[s.section, first && s.firstSection]}>
      <View style={s.secHead}>
        <Icon size={18} color={colors.primary} />
        <Text style={s.secTitle}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}
const TIPS = [0, 20, 30, 50];

// The server's payment keys, shown with the same rows the app always had.
const SERVER_PAY = {
  cash: { label: 'Cash on delivery', sub: 'Pay when it arrives', Icon: Banknote },
  wallet: { label: 'Aodo Wallet', Icon: Wallet },
  razorpay: { label: 'UPI', sub: 'GPay, PhonePe, Paytm, cards', Icon: Smartphone },
};

function PayRows({ value, onChange, total, methods, balance }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const walletOn = useWalletEnabled();
  return (
    <View style={[s.panel, { overflow: 'hidden' }]}>
      {methods
        .filter(k => SERVER_PAY[k] && (k !== 'wallet' || walletOn))
        .map((k, i) => {
          const { label, sub, Icon } = SERVER_PAY[k];
          const low = k === 'wallet' && balance < total;
          const on = value === k;
          return (
            <Press
              key={k}
              disabled={low}
              onPress={() => onChange(k)}
              style={[
                s.payRow,
                i > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
                on && s.payRowOn,
                low && { opacity: 0.5 },
              ]}
            >
              <View style={[s.iconTile, on && { backgroundColor: colors.primaryLight }]}>
                <Icon size={20} color={on ? colors.primary : colors.text} />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={s.name}>{label}</Text>
                <Text style={s.muted}>
                  {k === 'wallet'
                    ? low
                      ? `Balance ₹${balance} — not enough`
                      : `Balance ₹${balance}`
                    : sub ?? ' '}
                </Text>
              </View>
              {on ? (
                <View style={s.tick}>
                  <Check size={14} color={colors.onPrimary} strokeWidth={3} />
                </View>
              ) : (
                <Circle size={22} color={colors.border} />
              )}
            </Press>
          );
        })}
    </View>
  );
}

const BillLine = ({ k, v, bold, green }) => {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.line}>
      <Text style={[s.lineK, bold && s.bold]}>{k}</Text>
      <Text style={[s.lineK, bold && s.bold, green && { color: colors.green }]}>
        {v}
      </Text>
    </View>
  );
};

function Bill({ bill }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.panel}>
      {bill.bulk?.needsApproval && (
        <View style={s.bulkStrip} accessibilityRole="text">
          <Info size={16} color={colors.primary} />
          <Text style={s.bulkText}>
            Bulk order: the store confirms it first{bill.bulk.timeoutMin ? ` (within ${bill.bulk.timeoutMin} min)` : ''}. If it cannot, you are refunded.
          </Text>
        </View>
      )}
      {bill.discount > 0 && (
        <View style={s.saveStrip}>
          <TicketPercent size={16} color={colors.green} />
          <Text style={s.saveText}>You are saving ₹{bill.discount} on this order</Text>
        </View>
      )}
      <View style={{ padding: 16 }}>
        <BillLine k="Item total" v={`₹${Math.round((bill.subtotal + (bill.offer?.savings || 0)) * 100) / 100}`} />
        {bill.offer?.savings > 0 && <BillLine k="Free item offer" v={`-₹${bill.offer.savings}`} green />}
        {bill.freebie?.earned?.claimed && <BillLine k={`Free ${bill.freebie.earned.name}`} v="FREE" green />}
        <BillLine
          k="Delivery fee"
          v={bill.delivery ? `₹${bill.delivery}` : 'FREE'}
          green={!bill.delivery}
        />
        {bill.packaging > 0 && (
          <BillLine k="Packaging" v={`₹${bill.packaging}`} />
        )}
        {bill.platformFee > 0 && (
          <BillLine k="Platform fee" v={`₹${bill.platformFee}`} />
        )}
        {bill.discount > 0 && (
          <BillLine k={`Coupon (${bill.coupon})`} v={`-₹${bill.discount}`} green />
        )}
        {bill.tax > 0 && <BillLine k="Taxes" v={`₹${bill.tax}`} />}
        {bill.tip > 0 && <BillLine k="Delivery tip" v={`₹${bill.tip}`} />}
        {!!bill.roundOff && <BillLine k="Round off" v={`${bill.roundOff < 0 ? '-' : ''}₹${Math.abs(bill.roundOff)}`} />}
        <View style={s.hr} />
        <View style={s.line}>
          <Text style={s.payK}>To pay</Text>
          <Text style={s.payV}>₹{bill.total}</Text>
        </View>
      </View>
    </View>
  );
}

export function CheckoutScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { items, total, vertical, lastVertical, storeId, shop, coupon, setCoupon, clear, claimFreebie, setClaimFreebie } =
    useCart();
  const { selected } = useAddresses();
  const { addOrder } = useOrders();
  const { balance, reload: reloadWallet } = useWallet();
  const { user } = useAuth();
  const [method, setMethod] = useState('');
  const [note, setNote] = useState('');
  const [tip, setTip] = useState(0);
  const [placing, setPlacing] = useState(false);
  const [payError, setPayError] = useState('');
  // Blocks a second tap that lands before 'placing' re-renders.
  const placingRef = useRef(false);
  // One key per checkout attempt: a retry returns the same order instead of a second one.
  const attemptKey = useRef(newIdempotencyKey());
  // What the current key was used for. The server refuses a key reused with a different body (422), so a changed
  // order (another payment method after a cancelled Razorpay sheet, a new tip or note) gets a fresh key.
  const attemptBody = useRef('');
  const quote = useQuote({ tip });
  const bill = quote.bill;
  const methodsReq = useAsync(`pm:${vertical}`, () => paymentMethods(vertical));
  const walletOn = useWalletEnabled();
  const codLimit = useCodLimit(vertical);
  const codTooHigh = !!codLimit && bill.total > codLimit;
  const methods = useMemo(
    () => (methodsReq.data || []).filter(k => SERVER_PAY[k] && (k !== 'wallet' || walletOn) && !(k === 'cash' && codTooHigh)),
    [methodsReq.data, walletOn, codTooHigh],
  );

  // A coupon stops applying when the cart shrinks below its minimum.
  useEffect(() => {
    if (coupon && couponError(coupon, total)) setCoupon(null);
  }, [coupon, total, setCoupon]);
  // Pick the first method that is on; drop a pick that went off or that the wallet cannot cover.
  useEffect(() => {
    if (!methods.length) return;
    if (!methods.includes(method) || (method === 'wallet' && balance < bill.total)) {
      setMethod(
        methods.find(m => m !== 'wallet' || balance >= bill.total) || methods[0],
      );
    }
  }, [methods, method, balance, bill.total]);

  if (items.length === 0 && !placing) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Checkout" />
        <EmptyState
          title="Your cart is empty"
          body="Add something to your cart to check out."
          actionLabel={lastVertical === 'qc' ? 'Browse Dailyneeds' : 'Browse food'}
          onAction={() => {
            requestService(lastVertical === 'qc' ? 'grocery' : 'food');
            goToTab('Home');
          }}
        />
      </View>
    );
  }

  const place = async () => {
    if (!selected || !method || placingRef.current) return;
    placingRef.current = true;
    setPlacing(true);
    setPayError('');
    try {
      const args = {
        storeId,
        items,
        address: selected,
        coupon: coupon?.code,
        tip,
        claimFreebie,
        note: note.trim(),
        phone: user?.phone,
        expectedTotal: Number(bill.total),
      };
      const body = JSON.stringify({ ...args, method });
      if (attemptBody.current && attemptBody.current !== body) attemptKey.current = newIdempotencyKey();
      attemptBody.current = body;
      let { order, payment } = await placeOrder(
        vertical,
        args,
        method,
        attemptKey.current,
      );
      if (method === 'razorpay' && payment) {
        const paid = await payOnline(vertical, order, payment, user);
        order = paid || order;
      }
      // The placing answer does not name the restaurant; the order read back does.
      order =
        (await getOrder(vertical, order.id).catch(() => null)) || {
          ...order,
          title: shop,
          storeId,
        };
      addOrder(order);
      dropCache('stores:');
      clear();
      reloadWallet();
      attemptKey.current = newIdempotencyKey();
      haptic('success');
      resetOverTabs('OrderSuccess', { id: order.id, type: order.type });
    } catch (e) {
      haptic('error');
      const priceMoved =
        e?.data?.code === 'PRICE_CHANGED' || e?.data?.error?.code === 'PRICE_CHANGED';
      if (priceMoved) {
        // No order was made: show the new total and let the customer decide again (a fresh key for that new attempt).
        attemptKey.current = newIdempotencyKey();
        quote.retry();
      }
      setPayError(
        priceMoved
          ? 'Prices changed since you opened checkout. Please check the new total and place the order again.'
          : e?.message || 'We could not place your order. Please try again.',
      );
      // The same cart retried keeps its key, so it can never double-order.
      placingRef.current = false;
      setPlacing(false);
    }
  };

  const reason = !selected
    ? 'Add a delivery address to place your order.'
    : quote.deliverable === false
    ? quote.reason || 'This restaurant does not deliver to your address.'
    : quote.error && !quote.couponError
    ? quote.error // e.g. "This restaurant is not accepting orders right now", shown right above the button
    : '';
  const ready =
    !!selected &&
    !!method &&
    quote.priced &&
    quote.deliverable !== false &&
    !quote.couponError &&
    !quote.loading;
  const payLabel = `${method === 'cash' ? 'Place order' : 'Pay'} • ₹${bill.total}`;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <PageHeader
        title="Checkout"
        subtitle="Complete your order"
        Art={MapPin}
        left={
          <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.backBtn}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
        }
      />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 0, paddingBottom: 24 }}
      >
        <Section
          first
          title="Deliver to"
          Icon={MapPin}
          right={
            <Press
              onPress={() =>
                selected
                  ? nav.navigate('Addresses', { select: true })
                  : nav.navigate('AddAddress')
              }
            >
              <Text style={s.link}>{selected ? 'Change' : 'Add'}</Text>
            </Press>
          }
        >
          <Press
            style={s.card}
            onPress={() =>
              selected
                ? nav.navigate('Addresses', { select: true })
                : nav.navigate('AddAddress')
            }
          >
            <View style={[s.iconTile, { backgroundColor: colors.primaryLight }]}>
              {selected ? <House size={22} color={colors.primary} /> : <MapPin size={22} color={colors.primary} />}
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={s.name}>{selected?.label ?? 'No address yet'}</Text>
              <Text style={s.muted}>
                {selected ? formatAddress(selected) : 'Tap to add an address'}
              </Text>
            </View>
            <ChevronRight size={18} color={colors.muted} />
          </Press>
          <View style={s.chips}>
            {NOTES.map(({ text: n, Icon: NIcon }) => (
              <Press
                key={n}
                onPress={() => setNote(cur => (cur === n ? '' : n))}
                style={[s.chip, note === n && s.chipOn]}
              >
                <NIcon size={14} color={note === n ? colors.primary : colors.muted} />
                <Text style={[s.chipText, note === n && { color: colors.primary }]}>
                  {n}
                </Text>
              </Press>
            ))}
          </View>
          <Field
            label="Add instructions for your delivery partner"
            value={note}
            onChangeText={setNote}
            maxLength={200}
            containerStyle={{ marginTop: 4 }}
          />
        </Section>

        <Section title="Tip your delivery partner" Icon={Heart}>
          <View style={[s.chips, { marginTop: 0 }]}>
            {TIPS.map(t => (
              <Press
                key={t}
                onPress={() => setTip(t)}
                style={[s.chip, tip === t && s.chipOn]}
              >
                <Text style={[s.chipText, tip === t && { color: colors.primary }]}>
                  {t === 0 ? 'No tip' : `₹${t}`}
                </Text>
              </Press>
            ))}
          </View>
        </Section>

        {/* Coupons are applied in the Cart; here the applied one only shows in the bill. If the server refuses it now, say so and let it be removed. */}
        {quote.couponError ? (
          <View style={s.inlineError} accessibilityLiveRegion="polite">
            <AlertCircle size={16} color={colors.danger} />
            <Text style={[s.inlineErrorText, { flex: 1 }]}>{quote.couponError}</Text>
            {coupon ? (
              <Press onPress={() => setCoupon(null)} accessibilityRole="button" accessibilityLabel="Remove coupon" style={{ paddingHorizontal: 8, minHeight: 44, justifyContent: 'center' }}>
                <Text style={s.link}>Remove</Text>
              </Press>
            ) : null}
          </View>
        ) : null}

        <Section title="Payment method" Icon={CreditCard}>
          {methodsReq.loading && !methods.length ? (
            <Skeleton height={64} />
          ) : methodsReq.error && !methods.length ? (
            <ErrorState
              compact
              title="Could not load payment options"
              body={methodsReq.error}
              onAction={methodsReq.reload}
            />
          ) : methods.length === 0 ? (
            <EmptyState
              compact
              title="No payment method is available"
              body="Please try again in a little while."
              actionLabel="Reload"
              onAction={methodsReq.reload}
            />
          ) : (
            <PayRows
              value={method}
              onChange={k => {
                setMethod(k);
                setPayError('');
              }}
              total={bill.total}
              methods={methods}
              balance={balance}
            />
          )}
          {codTooHigh && (methodsReq.data || []).includes('cash') ? (
            <Text style={[s.inlineErrorText, { marginTop: 8 }]}>{`Cash on delivery is available up to ₹${codLimit}. Please pay online or with your wallet.`}</Text>
          ) : null}
        </Section>

        <Section title="Bill details" Icon={Receipt}>
          {bill.freebie ? (
            <View style={{ marginBottom: 12 }}>
              <FreebieRow freebie={bill.freebie} onClaim={setClaimFreebie} busy={quote.loading || placing} accent={colors.primary} />
            </View>
          ) : null}
          {quote.loading && !quote.priced ? (
            <Skeleton height={120} />
          ) : (
            <Bill bill={bill} />
          )}
          {quote.error ? (
            <View style={s.inlineError} accessibilityLiveRegion="polite">
              <AlertCircle size={16} color={colors.danger} />
              <Text style={s.inlineErrorText}>{quote.error}</Text>
              <Press onPress={quote.retry}>
                <Text style={s.link}>Retry</Text>
              </Press>
            </View>
          ) : null}
        </Section>
      </ScrollView>
      <View style={[s.footer, { paddingBottom: insets.bottom + 12 }]}>
        {payError ? (
          <View style={s.inlineError} accessibilityLiveRegion="polite">
            <AlertCircle size={16} color={colors.danger} />
            <Text style={s.inlineErrorText}>{payError}</Text>
          </View>
        ) : null}
        {quote.errorInfo?.code === 'ITEM_UNAVAILABLE' ? <UnavailableNotice quote={quote} /> : reason ? <Text style={s.reason}>{reason}</Text> : null}
        <View style={s.safeRow}>
          <ShieldCheck size={14} color={colors.green} />
          <Text style={s.safeText}>Safe and secure checkout</Text>
        </View>
        {placing ? (
          <View style={s.processing}>
            <ActivityIndicator color={colors.onPrimary} />
            <Text style={s.processingText}>
              {method === 'razorpay'
                ? `Processing ${paymentLabel('upi')}...`
                : 'Placing order...'}
            </Text>
          </View>
        ) : (
          <GoldButton title={payLabel} onPress={place} disabled={!ready} />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

export function CouponsScreen() {
  const insetB = useSafeAreaInsets().bottom;
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { params } = useRoute();
  const { coupon, setCoupon, total } = useCart();
  const subtotal = params?.subtotal ?? total;
  const storeId = params?.storeId;
  const browsing = params?.subtotal == null;
  const offersReq = useAsync(`offers:${params?.vertical || 'all'}`, async () => {
    if (params?.vertical) return listOffers(params.vertical);
    const [f, q] = await Promise.all([
      listOffers('food').catch(() => []),
      listOffers('qc').catch(() => []),
    ]);
    return [...f, ...q];
  });
  // An offer tied to one restaurant shows only for that restaurant (and in the browse list).
  const coupons = (offersReq.data || []).filter(
    c => !storeId || !c.storeId || c.storeId === storeId,
  );
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');

  const apply = c => {
    const err = couponError(c, subtotal);
    if (err) {
      setCodeError(err);
      return;
    }
    setCoupon(c);
    nav.goBack();
  };
  const manual = () => {
    const c = coupons.find(x => x.code === code.trim().toUpperCase());
    if (!c) {
      setCodeError('That code does not match any offer. Check it and try again.');
      return;
    }
    apply(c);
  };
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title={browsing ? 'Offers & Coupons' : 'Apply coupon'} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: 16 + insetB }}
      >
        {!browsing && (
          <>
            <View style={s.codeRow}>
              <Field
                label="Coupon code"
                placeholder="Enter coupon code"
                value={code}
                onChangeText={t => {
                  setCode(t.replace(/[^a-zA-Z0-9]/g, ''));
                  setCodeError('');
                }}
                maxLength={20}
                autoCapitalize="characters"
                error={codeError ? ' ' : ''}
                containerStyle={{ flex: 1, marginTop: 0 }}
              />
              <Press
                onPress={manual}
                disabled={!code.trim()}
                style={[s.applyBtn, !code.trim() && { opacity: 0.5 }]}
              >
                <Text style={s.applyText}>APPLY</Text>
              </Press>
            </View>
            {codeError ? (
              <View style={s.inlineError} accessibilityLiveRegion="polite">
                <AlertCircle size={16} color={colors.danger} />
                <Text style={s.inlineErrorText}>{codeError}</Text>
              </View>
            ) : null}
          </>
        )}
        <Text style={[s.sec, { marginTop: browsing ? 0 : 20 }]}>
          Available coupons
        </Text>
        {offersReq.loading && !offersReq.data ? (
          <View style={{ gap: 10, marginTop: 10 }}>
            <Skeleton height={76} />
            <Skeleton height={76} />
          </View>
        ) : offersReq.error && !offersReq.data ? (
          <ErrorState
            compact
            title="Could not load offers"
            body={offersReq.error}
            onAction={offersReq.reload}
          />
        ) : coupons.length === 0 ? (
          <EmptyState
            compact
            icon={TicketPercent}
            title="No offers right now"
            body="New offers show up here as they come."
          />
        ) : (
          coupons.map(c => {
            const err = couponError(c, subtotal);
            const on = coupon?.code === c.code;
            return (
              <View key={c.code} style={[s.coupon, err && !browsing && s.dim]}>
                <View style={s.couponIcon}>
                  <Percent size={20} color={colors.orange} />
                </View>
                <View style={{ flex: 1, marginHorizontal: 12 }}>
                  <Text style={s.code}>{c.code}</Text>
                  <Text style={s.name}>{c.title}</Text>
                  <Text style={s.muted}>{!browsing && err ? err : c.desc}</Text>
                </View>
                {!browsing &&
                  (on ? (
                    <Check size={20} color={colors.green} />
                  ) : (
                    <Press disabled={!!err} onPress={() => apply(c)}>
                      <Text style={s.link}>APPLY</Text>
                    </Press>
                  ))}
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

export function OrderSuccessScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { params } = useRoute();
  const { getOrder: findOrder } = useOrders();
  const order = findOrder(params?.id);
  const { lastVertical } = useCart();
  const scale = useSharedValue(0);
  useEffect(() => {
    scale.value = withSpring(1, { damping: 8 });
  }, [scale]);
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const insets = useSafeAreaInsets();
  const isRide = order?.type === 'ride';
  const isService = order?.type === 'service';
  return (
    <View
      style={[
        s.successWrap,
        { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 16 },
      ]}
    >
      <LinearGradient colors={[colors.greenLight, colors.bg]} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.6 }} style={s.successBg} pointerEvents="none" />
      <Confetti palette={[colors.success, colors.primary, colors.gold, colors.verticals.food.color, colors.verticals.taxi.color, colors.verticals.grocery.color]} />
      <View style={s.center}>
        <Animated.View style={[s.successHaloOuter, { backgroundColor: colors.greenLight }, pop]}>
          <View style={[s.successHaloInner, { backgroundColor: colors.greenLight, borderColor: colors.green }]}>
            <View style={s.successRing}>
              <Check size={44} color={colors.onPrimary} strokeWidth={3.4} />
            </View>
          </View>
        </Animated.View>
        <Text style={s.successTitle}>
          {isRide
            ? order?.isParcel
              ? 'Parcel booked!'
              : 'Ride requested!'
            : isService
            ? 'Booking confirmed!'
            : 'Order placed!'}
        </Text>
        <Text style={s.successHint}>
          {isRide
            ? order?.isParcel
              ? 'We are finding a driver to pick up your parcel. You will get a pickup code and a delivery code to share.'
              : 'We are finding a driver near you.'
            : isService
            ? 'A professional will be assigned shortly.'
            : order?.title
            ? `${order.title} has received your order.`
            : 'The restaurant has been notified.'}
        </Text>
        {order ? (
          <View style={s.successCard}>
            {(order.items || []).length ? (
              <>
                {order.items.slice(0, 4).map(i => (
                  <View key={`${i.id}-${i.name}`} style={s.successRow}>
                    <Text style={[s.successV, s.successItem]} numberOfLines={1}>{`${i.qty} × ${i.name}${i.free ? ' (free)' : ''}`}</Text>
                    <Text style={[s.successK, i.free && { color: colors.green }]}>{i.free ? 'FREE' : `₹${Math.round(i.qty * i.price * 100) / 100}`}</Text>
                  </View>
                ))}
                {order.items.length > 4 ? <Text style={s.successK}>{`+ ${order.items.length - 4} more`}</Text> : null}
                <View style={s.successDash} />
              </>
            ) : null}
            {order.address ? (
              <View style={s.successRow}>
                <Text style={s.successK}>Delivering to</Text>
                <Text style={s.successV} numberOfLines={2}>{formatAddress(order.address)}</Text>
              </View>
            ) : null}
            <View style={s.successRow}>
              <Text style={s.successK}>Order ID</Text>
              <Text style={s.successV}>{`#${order.code || order.id}`}</Text>
            </View>
            <View style={s.successRow}>
              <Text style={s.successK}>Payment</Text>
              <Text style={s.successV}>{paymentLabel(order.payment)}</Text>
            </View>
            <View style={s.successDash} />
            <View style={s.successRow}>
              <Text style={s.successTotalK}>Total</Text>
              <Text style={[s.successTotalV, { color: colors.green }]}>{`₹${order.bill.total}`}</Text>
            </View>
          </View>
        ) : null}
      </View>
      <GoldButton
        title={isRide ? (order?.isParcel ? 'Track parcel' : 'Track ride') : 'Track order'}
        onPress={() =>
          resetOverTabs('OrderTracking', { id: params?.id, type: order?.type })
        }
      />
      <Press
        onPress={() => {
          // Home goes back to the service this was for: a ride to Rides, a grocery order to Dailyneeds
          requestService(order?.type === 'ride' ? 'taxi' : lastVertical === 'qc' ? 'grocery' : 'food');
          goToTab('Home');
        }}
        style={s.ghost}
      >
        <Text style={s.ghostText}>Back to home</Text>
      </Press>
    </View>
  );
}
const makeStyles = colors => StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  section: { marginTop: 20 },
  firstSection: { marginTop: 0 },
  backBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, ...shadow },
  secHead: { flexDirection: 'row', alignItems: 'center', marginBottom: 12, gap: 8 },
  secIcon: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secTitle: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.text, letterSpacing: -0.2 },
  iconTile: {
    width: 40,
    height: 40,
    borderRadius: radius.sm,
    backgroundColor: colors.border + '55',
    alignItems: 'center',
    justifyContent: 'center',
  },
  payRowOn: { backgroundColor: colors.primaryLight },
  offerCard: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.primary + '66' },
  offerOn: { borderStyle: 'solid', backgroundColor: colors.greenLight, borderColor: colors.green },
  saveStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.greenLight,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  saveText: { fontSize: 13, fontWeight: '600', color: colors.green },
  bulkStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.borderLight,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  bulkText: { flex: 1, fontSize: 13, fontWeight: '600', color: colors.text },
  payK: { fontSize: 16, fontWeight: '700', color: colors.text },
  payV: { fontSize: 18, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  safeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 8 },
  safeText: { fontSize: 12, color: colors.muted },
  muted: { fontSize: 12, color: colors.muted, marginTop: 2 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text },
  link: { color: colors.blueBright, fontWeight: '600', fontSize: 13 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 14,
    ...shadow,
  },
  panel: { backgroundColor: colors.surface, borderRadius: radius.lg, ...shadow },
  payRow: { flexDirection: 'row', alignItems: 'center', padding: 14 },
  tick: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
  },
  line: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  lineK: { fontSize: 14, color: colors.muted },
  bold: { color: colors.text, fontWeight: '600' },
  hr: { height: 1, backgroundColor: colors.border, marginVertical: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
  input: {
    height: 46,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    marginTop: 12,
    fontSize: 14,
    color: colors.text,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  inlineErrorText: { flex: 1, fontSize: 12, color: colors.danger },
  reason: { fontSize: 12, color: colors.danger, marginBottom: 8 },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  processing: {
    height: 50,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  processingText: { color: colors.onPrimary, fontWeight: '600', fontSize: 15 },
  // flex-start: the red message under the field must not stretch the APPLY button with it
  codeRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  codeInput: {
    flex: 1,
    height: 48,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    fontSize: 14,
    color: colors.text,
  },
  applyBtn: {
    // same box as the outlined field next to it (56 high, outline starts 6 below its top)
    height: 56,
    marginTop: 6,
    paddingHorizontal: 20,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyText: { color: colors.onPrimary, fontWeight: '600' },
  sec: { fontSize: 16, fontWeight: '600', color: colors.text, marginBottom: 6 },
  coupon: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    marginTop: 10,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.gold + '66',
    ...shadow,
  },
  dim: { opacity: 0.55 },
  couponIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  code: { fontSize: 15, fontWeight: '700', color: colors.orange },
  successWrap: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16 },
  successBg: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  successHaloOuter: { width: 168, height: 168, borderRadius: 84, alignItems: 'center', justifyContent: 'center', opacity: 0.9 },
  successHaloInner: { width: 128, height: 128, borderRadius: 64, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  successRing: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow,
  },
  successTitle: { fontSize: 24, fontWeight: '700', color: colors.text, marginTop: 28 },
  successHint: { fontSize: 14, color: colors.textSecondary, marginTop: 8, textAlign: 'center', lineHeight: 20, paddingHorizontal: 8 },
  successCard: { alignSelf: 'stretch', marginTop: 28, padding: 16, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
  successRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6, gap: 12 },
  successItem: { flex: 1, textAlign: 'left' },
  successK: { fontSize: 14, color: colors.textSecondary },
  successV: { flexShrink: 1, fontSize: 14, fontWeight: '600', color: colors.text, textAlign: 'right' },
  successDash: { height: 1, marginVertical: 8, borderTopWidth: 1, borderStyle: 'dashed', borderColor: colors.border },
  successTotalK: { fontSize: 16, fontWeight: '600', color: colors.text },
  successTotalV: { fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  ghost: { height: 52, marginTop: 8, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  ghostText: { color: colors.text, fontWeight: '600', fontSize: 15 },
});
