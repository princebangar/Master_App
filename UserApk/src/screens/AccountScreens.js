import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Animated,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useIsFocused } from '@react-navigation/native';
import { haptic } from '../utils/haptics';
import { TAB_BAR_H, tabBarBottom } from '../utils/safeArea';
import {
  ClipboardList,
  MapPin,
  Wallet as WalletIcon,
  HelpCircle,
  Pencil,
  Trash2,
  CheckCircle2,
  ChevronRight,
  Gift,
  LogOut,
  Plus,
  ShoppingBag,
  Bike,
  Receipt,
  ArrowDownLeft,
  ArrowUpRight,
  User as UserIcon,
  Crown,
  Sparkles,
  Palette,
  Sun,
  Moon,
  Check,
  ArrowLeft,
  Bell,
  Headset,
  ShoppingBasket,
} from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import { useFreeDelivery, freeDeliveryProgress, cartSavings } from '../hooks/useFreeDelivery';
import { goToTab } from '../navigation/ref';
import { requestService, useFocusedService } from '../navigation/activeService';
import Press from '../components/Pressable';
import { assetUrl } from '../api/mappers';
import { Reveal } from '../components/Premium';
import { useOrders } from '../navigation/OrdersContext';
import { useAddresses } from '../navigation/AddressContext';
import {
  ScreenHeader,
  GoldButton,
  GuestPrompt,
} from '../components/Common';
import { useAuth } from '../navigation/AuthContext';
import { useCart } from '../navigation/CartContext';
import { useWallet } from '../navigation/WalletContext';
import { WalletHero, TxnGroups } from '../components/WalletParts';
import { formatMoney } from '../utils/money';
import { GuestHero, Section, SettingsRow, AppearanceCard, ProfileTop, StatsCard, PrefsCard, StatusScrim } from '../components/ProfileParts';
import { useWalletEnabled } from '../navigation/AppConfigContext';
import { OrdersList } from './OrderScreens';
import { ServiceBookingsTab } from './ServiceBookingsScreen';
import { Skeleton, EmptyState, ErrorState, useDialog, useToast, BottomSheet } from '../components/Kit';
import PageHeader from '../components/PageHeader';
import { deleteAccount, getStore, getMenu } from '../api/commerce';
import { useAsync } from '../hooks/useAsync';
import { CouponRow, FreebieRow, StoreCard, CartLineCard, CheckoutBar, CouponCelebration } from '../components/CartParts';
import { bogoLineNotes } from '../utils/bogo';
import { couponError } from '../utils/pricing';
import { useQuote } from '../hooks/useQuote';
import UnavailableNotice from '../components/UnavailableNotice';
export function CartScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { items, total, add, dec, remove, clear, coupon, setCoupon, shop, count, vertical, lastVertical, storeId, setClaimFreebie } = useCart();
  const { confirm } = useDialog();
  const { show } = useToast();
  const clearing = useRef(false);
  const clearCart = async () => {
    if (clearing.current) return;
    clearing.current = true;
    try {
      const ok = await confirm({
        title: 'Clear your cart?',
        body: `All ${count} ${count === 1 ? 'item' : 'items'} will be removed${shop ? ` from ${shop}` : ''}.`,
        confirmLabel: 'Clear cart',
        destructive: true,
      });
      if (!ok) return;
      clear();
      show('Cart cleared');
    } finally {
      clearing.current = false;
    }
  };
  const v = useVertical(vertical === 'qc' ? 'grocery' : 'food');
  const freeRule = useFreeDelivery(items.length ? vertical : null);
  const free = freeDeliveryProgress(freeRule, Number(total) || 0);
  const saved = cartSavings(items);
  const { requireAuth, user } = useAuth();
  const quote = useQuote();
  const bill = quote.bill;
  const freeSaved = bill.offer?.savings || 0;
  const freeNotes = bogoLineNotes(items, bill.offer?.notes);
  // the store the cart is from: its delivery time and rating sit under the name (nothing is shown until it answers)
  const storeKind = vertical === 'qc' ? 'qc' : 'food';
  const storeReq = useAsync(storeId ? `store:${storeKind}:${storeId}` : null, () => getStore(storeKind, storeId), { enabled: !!storeId && items.length > 0 });
  // pack size and stock of each line come from the seller's catalogue (the same cached request the product page uses)
  const menuReq = useAsync(storeId && items.length > 0 ? `menu:${storeKind}:${storeId}` : null, () => getMenu(storeKind, storeId), { enabled: !!storeId && items.length > 0 });
  const menuById = useMemo(() => new Map((menuReq.data?.dishes || []).map(d => [d.id, d])), [menuReq.data]);
  // A coupon is applied on the Coupons screen; when the customer comes back with a new one, celebrate it once.
  const focused = useIsFocused();
  const [celebrate, setCelebrate] = useState(null);
  const leftWith = useRef(undefined); // the coupon the cart had when the customer left it (undefined = never left)
  const codeNow = useRef(null);
  codeNow.current = coupon?.code || null;
  useEffect(() => {
    if (!focused) {
      leftWith.current = codeNow.current;
      return;
    }
    if (leftWith.current !== undefined && codeNow.current && codeNow.current !== leftWith.current) {
      haptic('success');
      setCelebrate({ code: codeNow.current, key: Date.now() });
    }
    leftWith.current = undefined;
  }, [focused]);
  const endCelebrate = useCallback(() => setCelebrate(null), []);
  const couponProblem =
    (coupon ? couponError(coupon, total) : null) || quote.couponError || null;
  // a cart the server says cannot be ordered right now (a dish out of its serving window or stock, the restaurant closed) is not checked out
  const cannotOrder = ['ITEM_UNAVAILABLE', 'RESTAURANT_CLOSED', 'RESTAURANT_PAUSED', 'MAX_ORDER_QUANTITY', 'MIN_ORDER_QUANTITY'].includes(quote.errorInfo?.code);
  const blocked = !!couponProblem || quote.deliverable === false || cannotOrder;
  if (items.length === 0) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <PageHeader
          title="My Cart"
          subtitle="Nothing added yet"
          Art={ShoppingBasket}
          left={
            <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.cartBack}>
              <ArrowLeft size={22} color={colors.text} />
            </Press>
          }
        />
        <View style={s.center}>
          <Reveal index={0}>
            <View style={s.cartEmptyRingOuter}>
              <View style={s.cartEmptyRingInner}>
                <View style={s.cartEmptyHalo}>
                  <ShoppingBag size={44} color={v.ink} />
                </View>
              </View>
            </View>
          </Reveal>
          <Text style={s.h}>Your cart is empty</Text>
          <Text style={s.muted}>{lastVertical === 'qc' ? 'Add something fresh to get started.' : 'Add something delicious to get started.'}</Text>
          <GoldButton
            title={lastVertical === 'qc' ? 'Browse Dailyneeds' : 'Browse Food'}
            onPress={() => {
              // back to Home on the tab the emptied cart belonged to (Dailyneeds or Food), not a list screen
              requestService(lastVertical === 'qc' ? 'grocery' : 'food');
              goToTab('Home');
            }}
            style={{ alignSelf: 'stretch', marginTop: 20 }}
          />
          <Text style={s.cartEmptyOr}>or start from</Text>
          <View style={s.cartEmptyRow}>
            {[
              { key: 'food', label: 'Food', Icon: Bike },
              { key: 'grocery', label: 'Dailyneeds', Icon: ShoppingBasket },
            ].map(({ key, label, Icon }) => (
              <Press
                key={key}
                onPress={() => {
                  requestService(key);
                  goToTab('Home');
                }}
                accessibilityRole="button"
                accessibilityLabel={`Browse ${label}`}
                style={s.cartEmptyChip}
              >
                <Icon size={18} color={colors.primary} />
                <Text style={s.cartEmptyChipText}>{label}</Text>
              </Press>
            ))}
          </View>
        </View>
      </View>
    );
  }
  const checkout = () => requireAuth(() => nav.navigate('Checkout'));
  // A re-price in flight (a coupon, a quantity, coming back to the cart) must not lock the button: the last priced bill is on screen and
  // Checkout prices the cart again itself. Only a cart that has no server price yet waits for one.
  const off = blocked || (quote.loading && !!bill.estimate);
  const accent = colors.primary;
  const storeSub = storeReq.data?.tags || storeReq.data?.area || '';
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageHeader
        title="My Cart"
        subtitle="Review your order"
        Art={ShoppingBasket}
        left={
          <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.cartBack}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
        }
        right={
          <Press onPress={clearCart} accessibilityRole="button" accessibilityLabel="Clear cart" style={s.cartClear}>
            <Trash2 size={16} color={colors.danger} />
            <Text style={s.cartClearText}>Clear</Text>
          </Press>
        }
      />
      <ScrollView contentContainerStyle={[s.cartList, { paddingBottom: (quote.error || couponProblem || quote.deliverable === false ? 220 : 100) + insets.bottom }]} showsVerticalScrollIndicator={false}>
        {/* who the order is from, and a way back to the store */}
        <Reveal index={0}>
          <StoreCard
            name={shop}
            sub={storeSub}
            store={storeReq.data}
            vertical={vertical}
            disabled={!storeId}
            onPress={() => (storeId ? (vertical === 'qc' ? nav.navigate('Grocery', { storeId }) : nav.navigate('Restaurant', { id: storeId })) : null)}
          />
        </Reveal>

        {free ? (
          <Reveal index={1}>
            <View style={[s.cartPerk, { backgroundColor: colors.primaryLight }]} accessibilityLabel={free.reached ? 'Free delivery' : `Add ${free.left} rupees more for free delivery`}>
              <View style={[s.cartPerkIcon, { backgroundColor: accent }]}>
                <Bike size={16} color={colors.onPrimary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[s.cartPerkText, { color: colors.primary }]}>
                  {free.reached ? 'Free delivery unlocked on this order' : `Add ₹${free.left} more to get free delivery`}
                </Text>
                {!free.reached ? (
                  <View style={s.cartFreeTrack}>
                    <View style={[s.cartFreeFill, { width: `${Math.round(free.pct * 100)}%`, backgroundColor: accent }]} />
                  </View>
                ) : null}
              </View>
            </View>
          </Reveal>
        ) : null}

        {/* the items: each line is its own card */}
        {items.map((item, index) => {
          const info = menuById.get(item.itemId);
          const inStock = !!info && info.available !== false && !(info.stockQty !== null && info.stockQty !== undefined && info.stockQty <= 0);
          const save = !item.variantId && !(item.addonIds || []).length && item.mrp > item.price ? Math.round((item.mrp - item.price) * item.qty * 100) / 100 : 0;
          return (
            <Reveal key={item.id} index={Math.min(index + 2, 6)}>
              <CartLineCard
                item={item}
                vertical={vertical}
                unit={info?.unit || ''}
                inStock={inStock}
                saved={save}
                offerNote={freeNotes[item.id]}
                onDec={() => dec(item.id)}
                onAdd={() => add(item)}
              />
            </Reveal>
          );
        })}
        {/* no coupon yet: a row that opens the Coupons screen. Once one is applied it shows as a pill on the bill (tap it to remove) */}
        {!bill.coupon ? (
          <Reveal index={4}>
            <CouponRow
              applied={null}
              saving={0}
              onOpen={() => nav.navigate('Coupons', { subtotal: total, storeId, vertical })}
              onRemove={() => setCoupon(null)}
              accent={accent}
              tint={colors.primaryLight}
            />
          </Reveal>
        ) : null}
        {/* the restaurant's free item above an order amount: how far it is, or Add / remove once it is reached */}
        {bill.freebie ? (
          <Reveal index={4}>
            <FreebieRow freebie={bill.freebie} onClaim={setClaimFreebie} busy={quote.loading} accent={accent} />
          </Reveal>
        ) : null}

        {/* the bill: a card, the amount to pay on a tinted foot */}
        <Reveal index={4}>
          <View style={s.cartPanel}>
            <View style={s.cartPanelHead}>
              <View style={[s.cartBillIcon, { backgroundColor: colors.primaryLight }]}>
                <Receipt size={18} color={colors.primary} />
              </View>
              <Text style={[s.cartPanelTitle, { flex: 1, marginLeft: 12 }]}>Bill Summary</Text>
              {bill.coupon ? (
                <View>
                  <Press
                    onPress={() => setCoupon(null)}
                    accessibilityRole="button"
                    accessibilityLabel={`${bill.coupon} applied. Tap to remove the coupon`}
                    style={[s.cartCouponPill, { backgroundColor: colors.greenLight }]}
                  >
                    <CheckCircle2 size={16} color={colors.green} />
                    <Text style={[s.cartCouponPillText, { color: colors.green }]}>Coupon Applied</Text>
                  </Press>
                </View>
              ) : null}
            </View>
            <View style={s.cartBillBody}>
              {/* the item total counts every unit in the cart, so it matches the lines above; free units come off right under it */}
              <Line k="Item Total" v={`₹${Math.round((bill.subtotal + freeSaved) * 100) / 100}`} />
              {freeSaved > 0 && (
                <View style={[s.cartDiscount, { backgroundColor: colors.greenLight }]}>
                  <Text style={[s.cartDiscountText, { color: colors.green }]}>Free item offer</Text>
                  <Text style={[s.cartDiscountText, { color: colors.green }]}>{`-₹${freeSaved}`}</Text>
                </View>
              )}
              {bill.freebie?.earned?.claimed && <Line k={`Free ${bill.freebie.earned.name}`} v="FREE" good accent={accent} />}
              <Line
                k="Delivery Fee"
                v={bill.estimate ? 'At checkout' : bill.delivery ? `₹${bill.delivery}` : 'FREE'}
                good={!bill.estimate && !bill.delivery}
                accent={accent}
              />
              {bill.packaging > 0 && <Line k="Packaging" v={`₹${bill.packaging}`} />}
              {bill.platformFee > 0 && <Line k="Platform Fee" v={`₹${bill.platformFee}`} />}
              {(bill.tax > 0 || !bill.estimate) && <Line k="Taxes" v={`₹${bill.tax}`} />}
              {!!bill.roundOff && <Line k="Round off" v={`${bill.roundOff < 0 ? '-' : ''}₹${Math.abs(bill.roundOff)}`} />}
              {bill.discount > 0 && (
                <View style={[s.cartDiscount, { backgroundColor: colors.greenLight }]}>
                  <Text style={[s.cartDiscountText, { color: colors.green }]}>Coupon Discount</Text>
                  <Text style={[s.cartDiscountText, { color: colors.green }]}>{`-₹${bill.discount}`}</Text>
                </View>
              )}
            </View>
            <View style={s.cartPayStrip}>
              <Text style={[s.cartPayLabel, { color: colors.text }]}>To Pay</Text>
              <Text style={[s.cartPayValue, { color: colors.green }]}>₹{bill.total}</Text>
            </View>
          </View>
        </Reveal>
        {bill.estimate && !couponProblem && (
          <Text style={s.cartNote}>
            {quote.loading
              ? 'Working out the delivery fee and taxes…'
              : quote.error
              ? 'Estimate only. The final price could not be worked out yet.'
              : user
              ? 'Estimate only. Delivery fee and taxes are added once you choose a delivery address.'
              : 'Estimate only. Delivery fee and taxes are added once you log in and choose a delivery address.'}
          </Text>
        )}
      </ScrollView>

      {/* the checkout bar: one big accent bar with the total and the button, floating over the page */}
      <View style={s.cartBarHost} pointerEvents="box-none">
        {/* why the cart cannot be ordered (closed, paused, item unavailable) sits right above the button, never lower down the page where it needs a scroll to be seen */}
        {quote.error ? <View style={{ paddingHorizontal: 16 }}><UnavailableNotice quote={quote} /></View> : null}
        {/* out of range for this address: said here too, not at the end of the list under the bar */}
        {!quote.error && quote.deliverable === false ? (
          <View style={{ paddingHorizontal: 16 }}><UnavailableNotice quote={{ error: quote.reason || 'We cannot deliver this order to your address.' }} /></View>
        ) : null}
        {couponProblem ? (
          <View style={[s.cartProblem, { backgroundColor: colors.surface, borderColor: colors.danger }]} accessibilityLiveRegion="polite">
            <Text style={[s.cartNote, { color: colors.danger, flex: 1 }]}>{`${String(couponProblem).replace(/\.$/, '')}. Remove the coupon to check out now.`}</Text>
            <Press onPress={() => setCoupon(null)} accessibilityRole="button" accessibilityLabel="Remove coupon" style={s.cartProblemBtn}>
              <Text style={[s.cartNote, { color: colors.primary, fontWeight: '700' }]}>Remove coupon</Text>
            </Press>
          </View>
        ) : null}
        <CheckoutBar total={bill.total} count={count} onPress={checkout} disabled={off} bottom={Math.max(insets.bottom, 12)} />
      </View>

      {celebrate && !quote.couponError ? <CouponCelebration key={celebrate.key} code={celebrate.code} saving={!bill.estimate && bill.coupon === celebrate.code ? bill.discount : 0} onDone={endCelebrate} /> : null}

    </View>
  );
}
const Line = ({ k, v, bold, good, accent }) => {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.line}>
      <Text style={[s.lineK, bold && s.bold]}>{k}</Text>
      <Text style={[s.lineV, bold && s.bold, good && { color: accent, fontWeight: '700' }]}>{v}</Text>
    </View>
  );
};
/** The Orders tab; `only` ('ride') narrows it to one kind, which is the Bookings tab of the Rides bottom bar. */
function OrdersTab({ title, only }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const service = useFocusedService();
  const heading = only ? title : service === 'grocery' ? 'Dailyneeds Orders' : service === 'food' ? 'Food Orders' : title;
  if (!user)
    return (
      <GuestPrompt
        title={only ? 'Log in to see your bookings' : 'Log in to see your orders'}
        body={only ? 'Track your rides in one place.' : 'Track food, rides and bookings in one place.'}
      />
    );
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.bg,
        paddingTop: insets.top + 16,
        paddingHorizontal: 16,
      }}
    >
      <Text style={s.title}>{heading}</Text>
      <OrdersList only={only} />
    </View>
  );
}
export const OrdersScreen = () => <OrdersTab title="Orders" />;
export const BookingsScreen = () => {
  const service = useFocusedService();
  if (service === 'services') return <ServiceBookingsTab />;
  return <OrdersTab title="Bookings" only="ride" />;
};
export function WalletScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { user } = useAuth();
  const nav = useNavigation();
  const { balance, txns, loading, loaded, error, reload } = useWallet();
  const walletOn = useWalletEnabled();
  const insets = useSafeAreaInsets();
  // the admin has switched the wallet off: there is no wallet screen (an old link or a stale back-stack lands here)
  if (!walletOn)
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Wallet" />
        <EmptyState icon={WalletIcon} title="Wallet is not available" body="Pay for orders with the other payment methods." actionLabel="Go back" onAction={() => nav.goBack()} />
      </View>
    );
  if (!user)
    return (
      <GuestPrompt
        title="Log in to use your wallet"
        body="Add money, get cashback and pay faster."
      />
    );
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
    <ScreenHeader title="Wallet" />
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        paddingTop: 4,
        paddingHorizontal: 16,
        paddingBottom: insets.bottom + 32,
      }}
    >
      <WalletHero
        balance={balance}
        txns={txns}
        loading={loading && !loaded}
        onAdd={() => nav.navigate('AddMoney')}
      />
      <Text style={[s.h, { marginTop: 26 }]}>Recent transactions</Text>
      {loading && !loaded && txns.length === 0 ? (
        <View style={{ gap: 10, marginTop: 8 }}>
          {[0, 1, 2].map(i => (
            <Skeleton key={i} height={56} rounded={radius.md} />
          ))}
        </View>
      ) : error && txns.length === 0 ? (
        <ErrorState
          compact
          title="Could not load your wallet"
          body={error}
          onAction={reload}
        />
      ) : txns.length === 0 ? (
        <EmptyState
          compact
          icon={WalletIcon}
          title="No transactions yet"
          body="Money you add or spend will show up here."
          actionLabel="Add money"
          onAction={() => nav.navigate('AddMoney')}
        />
      ) : null}
      {txns.length > 0 ? <TxnGroups txns={txns} onOpen={t => nav.navigate('WalletTxn', { id: t.id })} /> : null}
    </ScrollView>
    </View>
  );
}
export function ProfileScreen() {
  const { user, requireAuth, signOut } = useAuth();
  const { confirm } = useDialog();
  const walletOn = useWalletEnabled();
  // no wallet tile when the admin has the wallet switched off (walletOn)
  const { isDark, setThemeMode, accent, setAccent, accents, colors } = useTheme();
  const { balance: walletBalance, loaded: walletLoaded } = useWallet();
  const { orders } = useOrders();
  const { addresses } = useAddresses();
  const orderCount = orders.length;
  const addressCount = addresses.length;
  const s = useThemedStyles(makeStyles);
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const scrollY = useRef(new Animated.Value(0)).current;
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true }), [scrollY]);
  const logout = async () => {
    const ok = await confirm({
      icon: 'logout',
      title: 'Log out?',
      body: "You'll need to log in again to place orders.",
      confirmLabel: 'Log out',
      destructive: true,
    });
    if (ok) signOut();
  };
  const toast = useToast();
  const [deleting, setDeleting] = React.useState(false);
  const removeAccount = async () => {
    if (deleting) return;
    const ok = await confirm({
      icon: 'delete',
      title: 'Delete your account?',
      body: 'Your account and saved details will be permanently deleted. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteAccount();
      signOut(); // the account is gone: back to Home as a guest
    } catch (e) {
      toast.show(e?.message || 'Could not delete the account. Please try again.', { tone: 'error' });
    } finally {
      setDeleting(false);
    }
  };
  const pad = {
    paddingTop: insets.top + 12,
    paddingHorizontal: 16,
    paddingBottom: tabBarBottom(insets.bottom) + TAB_BAR_H + 24,
  };
  const appearance = <AppearanceCard isDark={isDark} setThemeMode={setThemeMode} accent={accent} accents={accents} setAccent={setAccent} />;
  const helpRow = (
    <Section title="Support">
      <SettingsRow first tint={colors.purple} Icon={HelpCircle} label="Help & Support" hint="Questions, issues and contact" onPress={() => nav.navigate('Help')} />
    </Section>
  );
  if (!user) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false} contentContainerStyle={pad}>
          <GuestHero
            text={walletOn ? 'Log in for orders, wallet and offers.' : 'Log in for orders and offers.'}
            onLogin={() => requireAuth(() => {})}
          />
          {appearance}
          {helpRow}
        </Animated.ScrollView>
        <StatusScrim scrollY={scrollY} />
      </View>
    );
  }
  const name = user.name || 'Aodo user';
  const heroStats = [
    { label: 'Orders', value: String(orderCount), Icon: ShoppingBag, tint: colors.primary },
    { label: 'Addresses', value: String(addressCount), Icon: MapPin, tint: colors.blue, onPress: () => nav.navigate('Addresses') },
    ...(walletOn ? [{ label: 'Wallet', value: walletLoaded ? `₹${formatMoney(walletBalance)}` : '-', Icon: WalletIcon, tint: colors.green, onPress: () => nav.navigate('Wallet') }] : []),
  ];
  const body = { paddingHorizontal: 16 };
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
    <Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: tabBarBottom(insets.bottom) + TAB_BAR_H + 24 }}>
      <ProfileTop
        name={name}
        phone={user.phone}
        email={user.email}
        photo={user.profileImage ? assetUrl(user.profileImage) : ''}
        initial={(user.name || user.phone || 'U').slice(0, 1).toUpperCase()}
        onEdit={() => nav.navigate('EditProfile')}
      />
      <StatsCard stats={heroStats} />

      <View style={body}>
        <Reveal index={1}>
          <Section title="My account">
            <SettingsRow first tint={colors.blue} Icon={MapPin} label="Addresses" hint={addressCount ? `${addressCount} saved ${addressCount === 1 ? 'address' : 'addresses'}` : 'Add your delivery address'} onPress={() => nav.navigate('Addresses')} />
            {walletOn ? (
              <SettingsRow tint={colors.green} Icon={WalletIcon} label="Wallet" hint={walletLoaded ? `Balance ₹${formatMoney(walletBalance)}` : 'Your balance and payments'} actionLabel="Add money" onAction={() => nav.navigate('AddMoney')} onPress={() => nav.navigate('Wallet')} />
            ) : null}
            <SettingsRow tint={colors.purple} Icon={Bell} label="Notifications" hint="Order and offer updates" onPress={() => nav.navigate('Notifications')} />
          </Section>
        </Reveal>

        <Reveal index={2}>
          <View style={s.sectionGap}>
            <Text style={s.groupTitle}>Preferences</Text>
            <PrefsCard isDark={isDark} setThemeMode={setThemeMode} accent={accent} accents={accents} setAccent={setAccent} />
          </View>
        </Reveal>

        <Reveal index={3}>
          <Section title="Support & more">
            <SettingsRow first tint={colors.blue} Icon={HelpCircle} label="Help & Support" hint="FAQs, issues and contact" onPress={() => nav.navigate('Help')} />
            <SettingsRow tint={colors.gold} Icon={Gift} label="Refer & Earn" hint="Invite friends with your code" onPress={() => nav.navigate('Refer')} />
          </Section>
        </Reveal>

        <Reveal index={4}>
          <View style={s.sectionGap}>
            <View style={s.groupCard}>
              <Press onPress={logout} accessibilityRole="button" accessibilityLabel="Log out" style={s.logoutRow}>
                <LogOut size={18} color={colors.danger} />
                <Text style={s.logoutText}>Log out</Text>
              </Press>
            </View>
          </View>
        </Reveal>

        {/* asks first, then deletes the account for real */}
        <Press onPress={removeAccount} disabled={deleting} accessibilityRole="button" accessibilityLabel="Delete account" style={[s.deleteBtn, deleting && s.deleteBtnBusy]}>
          {deleting ? <ActivityIndicator size="small" color={colors.danger} /> : <Trash2 size={18} color={colors.danger} />}
          <Text style={s.deleteText}>{deleting ? 'Deleting...' : 'Delete account'}</Text>
        </Press>
        <Text style={s.deleteHint}>This permanently removes your account and saved details.</Text>
        <Text style={s.version}>Version 1.0.0</Text>
      </View>
    </Animated.ScrollView>
    <StatusScrim scrollY={scrollY} />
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
  title: { fontSize: 20, fontWeight: '700', color: colors.text },
  h: { fontSize: 18, fontWeight: '600', color: colors.text, marginTop: 14 },
  muted: { fontSize: 12, color: colors.muted, marginTop: 2 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 12,
    marginTop: 10,
    ...shadow,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: 8,
  },
  stepBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qty: { color: colors.onPrimary, fontWeight: '600', minWidth: 16, textAlign: 'center' },
  bill: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    ...shadow,
  },
  line: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  lineK: { fontSize: 13, color: colors.textSecondary },
  bold: { color: colors.text, fontWeight: '600' },
  hr: { height: 1, backgroundColor: colors.border, marginVertical: 6 },
  footer: { padding: 16, backgroundColor: colors.bg },
  cartEmptyHalo: { width: 112, height: 112, borderRadius: 56, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryLight },
  cartEmptyRingOuter: { width: 168, height: 168, borderRadius: 84, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.borderLight },
  cartEmptyRingInner: { width: 140, height: 140, borderRadius: 70, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.borderLight, backgroundColor: colors.surface },
  cartEmptyOr: { fontSize: 12, color: colors.muted, marginTop: 24 },
  cartEmptyRow: { flexDirection: 'row', gap: 12, marginTop: 12 },
  cartEmptyChip: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight },
  cartEmptyChipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  cartList: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 120, gap: 14 },
  cartStore: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, borderLeftWidth: 4, ...shadow },
  cartClear: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.surface, ...shadow },
  cartBack: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, ...shadow },
  cartBillIcon: { width: 36, height: 36, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  cartBarHost: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  cartMenuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 8 },
  cartMenuText: { fontSize: 15, fontWeight: '600' },
  cartClearText: { fontSize: 13, fontWeight: '700', color: colors.danger },
  cartCountPill: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill },
  cartCountText: { fontSize: 12, fontWeight: '700' },
  cartStoreBadge: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  cartStoreKicker: { fontSize: 12, fontWeight: '500', color: colors.muted },
  cartStoreName: { fontSize: 16, fontWeight: '600', color: colors.text, marginTop: 1, letterSpacing: -0.3 },
  cartAddMore: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 48, borderRadius: radius.lg, borderWidth: 1.5, borderStyle: 'dashed' },
  cartAddMoreText: { fontSize: 12, fontWeight: '600' },
  cartPerk: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.md },
  cartPerkIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  cartPerkText: { fontSize: 12, fontWeight: '500' },
  cartFreeTrack: { height: 5, borderRadius: 3, backgroundColor: colors.surface, marginTop: 8, overflow: 'hidden' },
  cartFreeFill: { height: 5, borderRadius: 3 },
  cartPanel: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, overflow: 'hidden' },
  cartPanelHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4 },
  cartPanelTitle: { fontSize: 14, fontWeight: '600', color: colors.text, letterSpacing: -0.2 },
  cartPanelCount: { fontSize: 14, fontWeight: '600', color: colors.muted },
  cartRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 14, paddingHorizontal: 16 },
  cartRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cartImg: { width: 76, height: 76, borderRadius: 16 },
  cartInfo: { flex: 1, minHeight: 76 },
  cartName: { fontSize: 14, fontWeight: '500', color: colors.text, lineHeight: 19 },
  cartNoteLine: { fontSize: 12, color: colors.muted, marginTop: 2 },
  cartUnit: { fontSize: 12, color: colors.muted, marginTop: 2 },
  cartBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  cartLine: { fontSize: 14, fontWeight: '600', color: colors.text },
  cartStepper: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.pill, height: 36 },
  cartStepBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  cartQty: { fontSize: 14, fontWeight: '700', minWidth: 18, textAlign: 'center' },
  cartSaved: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: radius.md, paddingVertical: 12, paddingHorizontal: 14 },
  cartSavedText: { fontSize: 13, fontWeight: '600' },
  cartBillBody: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 14 },
  lineV: { fontSize: 13, fontWeight: '500', color: colors.text },
  cartPayStrip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 14 },
  cartCouponPill: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: radius.pill },
  cartCouponPillText: { fontSize: 12, fontWeight: '600' },
  cartDiscount: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 40, paddingHorizontal: 12, marginTop: 8, borderRadius: radius.md },
  cartDiscountText: { fontSize: 13, fontWeight: '600' },
  cartPayLabel: { fontSize: 14, fontWeight: '600' },
  cartPayValue: { fontSize: 20, fontWeight: '700' },
  cartNote: { fontSize: 12, color: colors.muted, lineHeight: 17, paddingHorizontal: 4 },
  cartProblem: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1 },
  cartProblemBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  cartFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    paddingHorizontal: 20,
    paddingTop: 14,
    backgroundColor: colors.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    shadowColor: colors.text,
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
    elevation: 12,
  },
  cartFooterLabel: { fontSize: 12, fontWeight: '500', color: colors.muted },
  cartFooterTotal: { fontSize: 24, fontWeight: '800', color: colors.text, letterSpacing: -0.4, marginTop: 1 },
  cartCta: { flex: 1, maxWidth: 220, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54, borderRadius: radius.pill },
  cartCtaText: { fontSize: 16, fontWeight: '700' },
  cartCtaArrow: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  walletCard: {
    backgroundColor: '#16181F',
    borderRadius: radius.lg,
    padding: 20,
    marginTop: 14,
  },
  txIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarGuest: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileHead: { flexDirection: 'row', alignItems: 'center' },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: colors.onPrimary, fontSize: 22, fontWeight: '700' },
  premium: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    backgroundColor: '#FEF3C7',
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
    marginTop: 6,
  },
  premiumText: { color: '#D97706', fontSize: 11, fontWeight: '600' },
  menu: { backgroundColor: colors.surface, borderRadius: radius.md, ...shadow },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  refer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primaryLight,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primary,
    padding: 14,
    marginTop: 16,
  },
  logoutOutline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 52, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.danger, backgroundColor: colors.surface, marginTop: 24 },
  sectionGap: { marginTop: 24 },
  groupTitle: { fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', color: colors.textSecondary, marginBottom: 8, marginLeft: 4 },
  groupCard: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, overflow: 'hidden', ...shadow },
  logoutRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 56 },
  logoutText: { fontSize: 15, fontWeight: '700', color: colors.danger },
  deleteBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 52, marginTop: 12, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.danger, backgroundColor: colors.dangerLight },
  deleteBtnBusy: { opacity: 0.6 },
  deleteText: { fontSize: 15, fontWeight: '700', color: colors.danger },
  deleteHint: { fontSize: 12, lineHeight: 17, color: colors.muted, textAlign: 'center', marginTop: 10, paddingHorizontal: 16 },
  version: { fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 14 },
  logout: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 50,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerLight,
    marginTop: 16,
  },
});
