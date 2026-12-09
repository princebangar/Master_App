import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  FlatList,
  TextInput,
  Share,
  useWindowDimensions,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useNavigation, useRoute } from '@react-navigation/native';
import { Crown, Star, Clock, Store, UtensilsCrossed, Search, X, MapPin, ArrowLeft, Share2, ChevronUp, ChevronDown, LayoutGrid, Bike, Leaf, BadgePercent } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, useThemedStyles, radius, shadow } from '../theme';
import { useBottomSpace } from '../utils/safeArea';
import { formatDistance } from '../utils/distance';

import { listStoresNear, getStore, getMenu } from '../api/commerce';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { useAsync } from '../hooks/useAsync';
import { usePullRefresh } from '../hooks/usePullRefresh';
import AppRefreshControl from '../components/AppRefreshControl';
import { useAddresses } from '../navigation/AddressContext';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import { SharedPhoto, openWithPhoto, takeFlight, useFlightTarget, beginFlight } from '../components/SharedPhoto';
import DishAdd from '../components/DishAdd';
import { HomeHeart, dishWishItem, storeWishItem } from '../components/HomeAdd';
import CustomizeSheet from '../components/CustomizeSheet';
import { ProgressiveList } from '../components/Later';
import { Skeleton, EmptyState, ErrorState, BottomSheet } from '../components/Kit';
import { useCart } from '../navigation/CartContext';
import { ScreenHeader, SearchBox } from '../components/Common';
import FloatingCartBar from '../components/FloatingCartBar';

/** Straight-line distance in km between two { lat, lng } points. */
const distanceKm = (a, b) => {
  const rad = d => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

/** Restaurant card in the grid (same look as ListingCard, with a closed badge and no fake rating). */
const StoreCard = React.memo(function StoreCard({ item, width, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const tag = useRef(`storecard-${item.id}-${Math.random().toString(36).slice(2, 7)}`).current;
  return (
    <Press onPress={() => openWithPhoto(item.id, tag, item.image, () => onPress?.(item.id))} style={[s.card, { width }, !item.open && { opacity: 0.75 }]}>
      <View>
        <SharedPhoto tag={tag}>
          <NetImage uri={item.image} style={s.cardImg} />
        </SharedPhoto>
        {!item.open ? (
          <View style={[s.cardBadge, { backgroundColor: colors.danger }]}>
            <Text style={s.cardBadgeText}>CLOSED</Text>
          </View>
        ) : null}
      </View>
      <View style={{ padding: 10 }}>
        <Text style={s.cardName} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={s.cardTags} numberOfLines={1}>
          {item.tags}
        </Text>
        <View style={s.cardMeta}>
          {item.rating ? (
            <>
              <Star size={12} color={colors.gold} fill={colors.gold} />
              <Text style={s.cardMetaText}>
                {item.rating}
                {item.count ? ` (${item.count})` : ''}
              </Text>
            </>
          ) : (
            <Text style={s.cardMetaText}>New</Text>
          )}
          {item.time ? (
            <>
              <Clock size={12} color={colors.muted} style={{ marginLeft: 6 }} />
              <Text style={s.cardMetaText} numberOfLines={1}>
                {item.time}
              </Text>
            </>
          ) : null}
        </View>
      </View>
    </Press>
  );
});

function GridSkeleton({ width }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.grid} accessibilityRole="progressbar" accessibilityLabel="Loading restaurants">
      {[0, 1, 2, 3].map(i => (
        <Skeleton key={i} width={width} height={160} rounded={radius.md} />
      ))}
    </View>
  );
}

export function FoodScreen() {
  const { inset } = useBottomSpace();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { width } = useWindowDimensions();
  const { selected } = useAddresses();
  const cw = (width - 32 - 12) / 2;
  // restaurants that serve the delivery place (address, picked place or phone location), same list and cache as the home screen
  const where = useDeliveryPoint(true);
  const pkey = where.point ? `${where.point.lat.toFixed(3)},${where.point.lng.toFixed(3)}` : 'none';
  const stores = useAsync(`stores:food:${pkey}`, () => listStoresNear('food', { point: where.point }), { enabled: !!where.point });
  const pull = usePullRefresh(() => [stores.reload()]);
  const [filter, setFilter] = useState('All');
  const [cuisine, setCuisine] = useState(null);
  const [q, setQ] = useState('');
  // one stable handler for every card, so the memoised StoreCard is not redrawn when the search text changes
  const openStore = useCallback(id => nav.navigate('Restaurant', { id }), [nav]);

  const all = useMemo(() => stores.data?.stores || [], [stores.data]);
  const here = where.point;
  const filters = useMemo(
    () => (here ? ['All', 'Nearby', 'Veg', 'Non-Veg'] : ['All', 'Veg', 'Non-Veg']),
    [here],
  );
  const cuisines = useMemo(() => {
    const names = [...new Set(all.flatMap(r => r.cuisine))].sort();
    return names.map(name => ({ name, image: all.find(r => r.cuisine.includes(name))?.image }));
  }, [all]);
  const openCount = useMemo(() => all.filter(r => r.open).length, [all]);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = all.filter(r => {
      if (needle && !`${r.name} ${r.tags}`.toLowerCase().includes(needle)) return false;
      if (cuisine && !r.cuisine.includes(cuisine)) return false;
      if (filter === 'Veg') return !!r.veg;
      if (filter === 'Non-Veg') return !r.veg;
      if (filter === 'Nearby') return !!r.location;
      return true;
    });
    if (filter === 'Nearby' && here) {
      return out
        .map(r => ({ r, d: distanceKm(here, r.location) }))
        .sort((a, b) => a.d - b.d)
        .map(x => x.r);
    }
    return out;
  }, [all, filter, cuisine, q, here]);

  const filtered = filter !== 'All' || !!cuisine || !!q.trim();
  const clear = () => {
    setFilter('All');
    setCuisine(null);
    setQ('');
  };
  const noPlace = !where.point && where.status !== 'detecting';
  const outOfService = stores.data?.serviceable === false;
  const loading = (stores.loading && !stores.data) || (!where.point && where.status === 'detecting');
  const failed = (!!stores.error && !stores.data) || noPlace || outOfService;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Food" cart />
      <ScrollView
        refreshControl={<AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 110 + inset }}
      >
        <SearchBox
          placeholder="Search for restaurants, cuisines..."
          value={q}
          onChangeText={setQ}
        />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingVertical: 12 }}
        >
          {filters.map(f => (
            <Press
              key={f}
              onPress={() => setFilter(f)}
              style={[s.chip, filter === f && s.chipOn]}
            >
              <Text style={[s.chipText, filter === f && { color: colors.onPrimary }]}>
                {f}
              </Text>
            </Press>
          ))}
        </ScrollView>

        <View style={s.promo}>
          <LinearGradient
            colors={colors.primaryGradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          {openCount > 0 ? (
            <View style={s.promoChip}>
              <Crown size={12} color={colors.onPrimary} />
              <Text style={s.promoChipText}>{openCount} OPEN NOW</Text>
            </View>
          ) : null}
          <Text style={s.promoTitle}>Top Restaurants</Text>
          <Text style={s.promoSub}>Best food, best deals!</Text>
        </View>

        <Text style={s.h}>{filtered ? `Results (${list.length})` : 'Top Restaurants'}</Text>
        {loading ? (
          <GridSkeleton width={cw} />
        ) : failed ? (
          <ErrorState
            title={outOfService ? "We don't deliver here yet" : noPlace ? 'Where should we deliver?' : 'Could not load restaurants'}
            body={outOfService ? stores.data?.message : noPlace ? where.message || 'Choose your delivery address to see restaurants that can reach you.' : stores.error}
            actionLabel={outOfService || noPlace ? 'Choose address' : undefined}
            onAction={outOfService || noPlace ? () => nav.navigate('Addresses', { select: true }) : stores.reload}
          />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Store}
            title={all.length === 0 ? 'No restaurants yet' : 'No restaurants match'}
            body={
              all.length === 0
                ? 'No restaurant is taking orders in your area right now. Check back soon.'
                : 'Try another filter or clear your search.'
            }
            actionLabel={all.length === 0 ? 'Refresh' : 'Clear filters'}
            onAction={all.length === 0 ? stores.reload : clear}
          />
        ) : (
          <View style={s.grid}>
            {/* the cards are drawn a few at a time: all of them at once froze the screen for ~0.4 s on opening */}
            <ProgressiveList
              key={`${filter}|${cuisine || ''}`}
              items={list}
              start={6}
              step={2}
              ms={70}
              render={r => (
                <StoreCard
                  key={r.id}
                  item={r}
                  width={cw}
                  onPress={openStore}
                />
              )}
            />
          </View>
        )}

        {cuisines.length > 0 ? (
          <>
            <Text style={s.h}>Popular Cuisines</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 14 }}
            >
              {cuisines.map(c => (
                <Press
                  key={c.name}
                  onPress={() => setCuisine(cur => (cur === c.name ? null : c.name))}
                  style={{ alignItems: 'center', width: 64 }}
                >
                  {c.image ? (
                    <NetImage
                      uri={c.image}
                      style={[s.cuisine, cuisine === c.name && s.cuisineOn]}
                    />
                  ) : (
                    <View style={[s.cuisine, s.cuisineIcon, cuisine === c.name && s.cuisineOn]}>
                      <UtensilsCrossed size={22} color={colors.muted} />
                    </View>
                  )}
                  <Text style={s.cuisineText} numberOfLines={2}>
                    {c.name}
                  </Text>
                </Press>
              ))}
            </ScrollView>
          </>
        ) : null}
      </ScrollView>
      <FloatingCartBar bottomOffset={16 + inset} />
    </View>
  );
}

/** The category chips: "All" first, then each category. Scrolls sideways (also inside the sticky header), shows the active one, and slides a little each time the page opens to show there is more. */
function CatChips({ cats, activeCat, onPick, s, colors }) {
  const ref = useRef(null);
  const xs = useRef({});
  // every time the restaurant page opens, the chips slide a little to show there is more
  React.useEffect(() => {
    const t1 = setTimeout(() => ref.current?.scrollTo({ x: 90, animated: true }), 500);
    const t2 = setTimeout(() => ref.current?.scrollTo({ x: 0, animated: true }), 1200);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []);
  React.useEffect(() => {
    const x = xs.current[activeCat];
    if (x != null) ref.current?.scrollTo({ x: Math.max(0, x - 40), animated: true });
  }, [activeCat]);
  return (
    <ScrollView
      ref={ref}
      horizontal
      nestedScrollEnabled
      directionalLockEnabled
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={s.catRow}
    >
      <Press
        onPress={() => onPick('')}
        accessibilityRole="button"
        accessibilityLabel="Show the whole menu"
        style={[s.catChip, !activeCat && s.catChipOn]}
      >
        <View style={s.catChipInner}>
          <LayoutGrid size={14} color={!activeCat ? colors.verticals.food.ink : colors.textSecondary} />
          <Text style={[s.catChipText, !activeCat && s.catChipTextOn]}>All</Text>
        </View>
      </Press>
      {cats.map(c => (
        <Press
          key={c}
          onPress={() => onPick(c)}
          onLayout={e => { xs.current[c] = e.nativeEvent.layout.x; }}
          accessibilityRole="button"
          accessibilityLabel={`Jump to ${c}`}
          style={[s.catChip, activeCat === c && s.catChipOn]}
        >
          <Text style={[s.catChipText, activeCat === c && s.catChipTextOn]} numberOfLines={1}>{c}</Text>
        </Press>
      ))}
    </ScrollView>
  );
}

/** One small rounded info chip (rating, area, hours, delivery time ...). */
function InfoChip({ icon: Icon, text, tint, s, colors }) {
  const fg = tint || colors.textSecondary;
  return (
    <View style={[s.infoChip, tint && { backgroundColor: `${tint}1F` }]}>
      {Icon ? <Icon size={14} color={fg} /> : null}
      <Text style={[s.infoChipText, tint && { color: tint, fontWeight: '700' }]} numberOfLines={1}>{text}</Text>
    </View>
  );
}

/** The sticky row on top of the menu: search, Veg only and the category chips. Same markup as before, now its own memoised piece.
 * The menu pieces get the styles and colours from the page (`s`, `colors`) instead of reading the theme themselves: a 100-dish menu
 * mounted three theme reads per row and scrolled worse. */
/**
 * The menu's Veg Only switch. It keeps its own on/off so it flips on the frame of the tap; the dish list follows as a
 * low-priority update (startTransition) and never holds the switch back.
 */
const MenuVegSwitch = React.memo(function MenuVegSwitch({ vegOnly, setVegOnly, s, colors }) {
  const [on, setOn] = useState(vegOnly);
  const onRef = useRef(vegOnly);
  useEffect(() => {
    onRef.current = vegOnly;
    setOn(vegOnly);
  }, [vegOnly]);
  const flip = useCallback(() => {
    const next = !onRef.current;
    onRef.current = next;
    setOn(next);
    startTransition(() => setVegOnly(next));
  }, [setVegOnly]);
  return (
    <Press
      onPress={flip}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel="Veg only"
      style={s.vegToggle}
    >
      <Text style={[s.vegToggleText, on && { color: colors.success }]}>Veg Only</Text>
      <View style={[s.vegSwitch, { backgroundColor: on ? colors.success : colors.border }]}>
        <View style={[s.vegKnob, on && { alignSelf: 'flex-end' }]} />
      </View>
    </Press>
  );
});

const MenuControls = React.memo(function MenuControls({ query, setQuery, vegOnly, setVegOnly, cats, activeCat, onPick, controlsTop, setControlsH, s, colors }) {
  return (
    <View style={[s.controls, { paddingTop: controlsTop }]} onLayout={e => setControlsH(e.nativeEvent.layout.height)}>
      <View style={s.ctrlRow}>
        <View style={s.searchBox}>
          <Search size={18} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search in menu"
            placeholderTextColor={colors.muted}
            style={s.searchInput}
            returnKeyType="search"
            autoCorrect={false}
            accessibilityLabel="Search dishes in this restaurant"
          />
          {query ? (
            <Press onPress={() => setQuery('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
              <X size={16} color={colors.muted} />
            </Press>
          ) : null}
        </View>
        <MenuVegSwitch vegOnly={vegOnly} setVegOnly={setVegOnly} s={s} colors={colors} />
      </View>
      {cats.length > 1 ? (
        <CatChips cats={cats} activeCat={activeCat} onPick={onPick} s={s} colors={colors} />
      ) : null}
    </View>
  );
});

/** A category heading in the menu (tap folds or opens it). Memoised: only redrawn when its own count or state changes. */
const MenuHeading = React.memo(function MenuHeading({ head, count, folded, filtering, onToggle, s, colors }) {
  return (
    <Press
      onPress={() => onToggle(head)}
      disabled={filtering}
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={`${head}, ${count} dishes, ${folded ? 'show' : 'hide'}`}
      style={s.secRow}
    >
      <View style={s.secBar} />
      <Text style={s.secTitle} numberOfLines={1}>{`${head} (${count})`}</Text>
      {filtering ? null : folded ? (
        <ChevronDown size={20} color={colors.textSecondary} />
      ) : (
        <ChevronUp size={20} color={colors.textSecondary} />
      )}
    </Press>
  );
});

/**
 * One dish row of the menu. Memoised: typing in the search box, Veg only or the top bar appearing no longer redraws every dish,
 * only the ones that come or go (the cart and wishlist still update their own ADD button and heart).
 */
const MenuDishRow = React.memo(function MenuDishRow({ item, storeId, storeName, store, closed, onOpen, onChoose, s, colors }) {
  const from = item.variants?.length ? item.variants[0].price : item.price;
  const saved = item.mrp > item.price && !item.variants?.length ? item.mrp - item.price : 0;
  return (
    <Press
      onPress={() => openWithPhoto(item.id, `menu-${item.id}`, item.image, () => onOpen({ ...item, storeId, storeName }))}
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, details`}
      style={s.dish}
    >
      <View style={s.dishText}>
        <View
          style={[
            s.vegDot,
            { borderColor: item.veg ? colors.green : colors.danger },
          ]}
        >
          <View
            style={[
              s.vegInner,
              {
                backgroundColor: item.veg ? colors.green : colors.danger,
              },
            ]}
          />
        </View>
        <Text style={s.dishName} numberOfLines={2}>
          {item.name}
        </Text>
        <Text style={s.dishPrice}>
          {item.variants?.length ? 'From ' : ''}₹{from}
          {saved ? <Text style={s.dishMrp}>{`  ₹${item.mrp}`}</Text> : null}
        </Text>
        {saved ? <Text style={s.dishSave}>{`You save ₹${saved}`}</Text> : null}
        {item.offerLabel ? <Text style={s.dishSave}>{item.offerLabel}</Text> : null}
        {item.available === false && item.servingLabel ? (
          <Text style={[s.dishDesc, { color: colors.danger, fontWeight: '600' }]} numberOfLines={2}>
            Not available now: {item.servingLabel}
          </Text>
        ) : item.desc ? (
          <Text style={s.dishDesc} numberOfLines={2}>
            {item.desc}
          </Text>
        ) : null}
      </View>
      <View style={s.dishMedia}>
        {item.image ? (
          <View>
            <SharedPhoto tag={`menu-${item.id}`}>
              <NetImage uri={item.image} style={s.dishImg} />
            </SharedPhoto>
            <HomeHeart item={dishWishItem(item, { id: storeId, name: storeName })} />
          </View>
        ) : null}
        <View style={item.image ? s.addOver : s.addPlain}>
          <DishAdd dish={item} store={store} closed={closed} onChoose={onChoose} color={colors.verticals.food.color} />
        </View>
      </View>
    </Press>
  );
});

const HERO_H = 224;
const BAR_H = 52;

export function RestaurantScreen() {
  const { inset } = useBottomSpace();
  const insets = useSafeAreaInsets();
  const nav = useNavigation();
  const { count: cartCount } = useCart();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { params } = useRoute();
  const id = params?.id;
  // the restaurant card's photo on Home flies to this page's photo, and back when the page closes (same flight as a dish page)
  const flight0 = useRef(takeFlight(id)).current;
  const flightTarget = useFlightTarget(HERO_H);
  useEffect(() => {
    if (!flight0) return undefined;
    beginFlight(flight0, flightTarget, false);
    return nav.addListener('beforeRemove', () => beginFlight(flight0, flightTarget, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, flight0]);
  const storeReq = useAsync(id ? `store:food:${id}` : null, () => getStore('food', id), {
    enabled: !!id,
  });
  const menuReq = useAsync(id ? `menu:food:${id}` : null, () => getMenu('food', id), {
    enabled: !!id,
  });
  const pull = usePullRefresh(() => [storeReq.reload(), menuReq.reload()]);
  const [choosing, setChoosing] = useState(null);
  const [query, setQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [activeCat, setActiveCat] = useState('');
  const [collapsed, setCollapsed] = useState({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const scrolledRef = useRef(false);
  const [controlsH, setControlsH] = useState(120);
  const listRef = useRef(null);
  const r = storeReq.data;
  const store = useMemo(() => (r ? { id: r.id, name: r.name, vertical: 'food' } : null), [r]);
  const barH = insets.top + BAR_H;
  const controlsTop = scrolled ? barH : 10;
  // height of what stays pinned on top while scrolling: the top bar plus the search row and the chips
  const pinnedH = controlsH - controlsTop + barH;

  // Flat rows: the sticky controls (search, Veg only, category chips), then for each category a heading and its dishes, in menu order.
  // Search and Veg only narrow the dishes; a category with nothing left disappears from the list and from the chips.
  // A category the customer folded away keeps its heading and count but hides its dishes (until a search or Veg only is on).
  const filtering = !!query.trim() || vegOnly;
  const { rows, cats, heads } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map();
    (menuReq.data?.dishes ?? []).forEach(d => {
      if (vegOnly && !d.veg) return;
      if (q && !`${d.name} ${d.desc}`.toLowerCase().includes(q)) return;
      const key = d.category || 'Menu';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(d);
    });
    const out = [{ key: 'controls', controls: true }];
    const hs = [];
    map.forEach((dishes, title) => {
      const folded = !filtering && !!collapsed[title];
      out.push({ key: `h:${title}`, head: title, count: dishes.length, folded });
      hs.push({ title, count: dishes.length });
      if (!folded) dishes.forEach(d => out.push({ key: d.id, dish: d }));
    });
    return { rows: out, cats: [...map.keys()], heads: hs };
  }, [menuReq.data, query, vegOnly, collapsed, filtering]);

  const jumpTo = cat => {
    const target = cat || cats[0];
    const index = rows.findIndex(x => x.head === target);
    if (index < 0) return;
    setActiveCat(cat || '');
    if (collapsed[target]) setCollapsed(c => ({ ...c, [target]: false }));
    listRef.current?.scrollToIndex({ index, animated: true, viewOffset: pinnedH + 8 });
  };

  // Stable handlers and row renderer, so the memoised rows above are not redrawn on every keystroke or scroll switch.
  // `jumpTo` itself is unchanged; the chips call the latest one through a ref.
  const jumpRef = useRef(jumpTo);
  jumpRef.current = jumpTo;
  const pickCat = useCallback(cat => jumpRef.current(cat), []);
  const toggleHead = useCallback(head => setCollapsed(c => ({ ...c, [head]: !c[head] })), []);
  const openDish = useCallback(d => nav.navigate('Dish', { id: d.id, storeId: d.storeId, dish: d }), [nav]);
  const rId = r?.id;
  const rName = r?.name;
  const menuClosed = r ? !r.open : false;
  const renderRow = useCallback(
    ({ item: row }) => {
      if (row.controls) {
        return (
          <MenuControls
            query={query}
            setQuery={setQuery}
            vegOnly={vegOnly}
            setVegOnly={setVegOnly}
            cats={cats}
            activeCat={activeCat}
            onPick={pickCat}
            controlsTop={controlsTop}
            setControlsH={setControlsH}
            s={s}
            colors={colors}
          />
        );
      }
      if (row.head) {
        return <MenuHeading head={row.head} count={row.count} folded={row.folded} filtering={filtering} onToggle={toggleHead} s={s} colors={colors} />;
      }
      return (
        <MenuDishRow
          item={row.dish}
          storeId={rId}
          storeName={rName}
          store={store}
          closed={menuClosed}
          onOpen={openDish}
          onChoose={setChoosing}
          s={s}
          colors={colors}
        />
      );
    },
    [query, vegOnly, cats, activeCat, pickCat, controlsTop, filtering, toggleHead, rId, rName, store, menuClosed, openDish, s, colors],
  );

  const onScroll = e => {
    const next = e.nativeEvent.contentOffset.y > HERO_H - barH;
    if (next !== scrolledRef.current) {
      scrolledRef.current = next;
      setScrolled(next);
    }
  };

  const shareStore = async () => {
    try {
      await Share.share({ message: `${r.name}${r.tags ? ` (${r.tags})` : ''}${r.area ? `, ${r.area}` : ''}: order on our app` });
    } catch (e) {
      // the customer closed the share sheet: nothing to do
    }
  };

  if (!r) {
    const failed = !!storeReq.error && !storeReq.loading;
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Restaurant" cart />
        {failed || !id ? (
          <ErrorState
            title="Could not open this restaurant"
            body={id ? storeReq.error : 'No restaurant was selected.'}
            onAction={id ? storeReq.reload : undefined}
          />
        ) : (
          <View
            style={{ padding: 16, gap: 10 }}
            accessibilityRole="progressbar"
            accessibilityLabel="Loading"
          >
            <Skeleton height={HERO_H} rounded={radius.md} />
            <Skeleton width="60%" height={22} />
            <Skeleton width="40%" height={14} />
          </View>
        )}
      </View>
    );
  }

  const closed = !r.open;
  const distance = formatDistance(r.distanceKm);
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <FlatList
        ref={listRef}
        refreshControl={<AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        data={rows}
        keyExtractor={row => row.key}
        stickyHeaderIndices={[1]} // the header counts as cell 0, so the controls row (first data row) is cell 1
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
        onScrollToIndexFailed={info => {
          // rows below the screen have not been measured yet: go near, then to the exact row
          listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
          setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, animated: true, viewOffset: pinnedH + 8 }), 120);
        }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 130 + inset }}
        ListHeaderComponent={
          <View style={{ marginHorizontal: -16, marginBottom: 4 }}>
            <View style={{ height: HERO_H }}>
              <NetImage uri={r.image} style={{ width: '100%', height: HERO_H }} />
              <View style={[s.heroBtns, { top: insets.top + 12 }]}>
                <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.heroBtn}>
                  <ArrowLeft size={22} color={colors.onPrimary} />
                </Press>
                <View style={{ flex: 1 }} />
                <HomeHeart style={s.heroHeart} item={storeWishItem({ ...r, tags: r.tags })} />
                <Press onPress={shareStore} accessibilityRole="button" accessibilityLabel="Share this restaurant" style={s.heroBtn}>
                  <Share2 size={20} color={colors.onPrimary} />
                </Press>
              </View>
            </View>
            <View style={s.summaryCard}>
              <LinearGradient colors={colors.verticals.food.hero} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={s.summaryBar} />
              <View style={s.summaryTop}>
                <NetImage uri={r.logo || r.image} style={s.logo} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.restName} numberOfLines={2}>{r.name}</Text>
                  {r.tags ? (
                    <View style={s.metaRow}>
                      <UtensilsCrossed size={14} color={colors.textSecondary} />
                      <Text style={s.metaText} numberOfLines={1}>{r.tags}</Text>
                    </View>
                  ) : null}
                </View>
                {r.rating ? (
                  <View style={s.ratingCol}>
                    <View style={s.ratingPill}>
                      <Star size={12} color={colors.onPrimary} fill={colors.onPrimary} />
                      <Text style={s.ratingPillText}>{r.rating}</Text>
                    </View>
                    {r.count ? <Text style={s.ratingsCount} numberOfLines={1}>{`${r.count} reviews`}</Text> : null}
                  </View>
                ) : null}
              </View>
              <View style={s.summaryMid}>
                <View style={[s.metaRow, { flex: 1, marginTop: 0 }]}>
                  {distance || r.area ? (
                    <>
                      <MapPin size={14} color={colors.textSecondary} />
                      <Text style={s.metaText} numberOfLines={1}>{[distance, r.area].filter(Boolean).join(' | ')}</Text>
                    </>
                  ) : null}
                </View>
                <View style={[s.openBadge, { backgroundColor: closed ? colors.danger : colors.success }]}>
                  <Text style={s.openBadgeText}>{closed ? (r.opensAt ? `Opens ${r.opensAt}` : 'Closed now') : 'Open now'}</Text>
                </View>
              </View>
              {r.time || r.veg ? (
                <View style={s.summaryFoot}>
                  {r.time ? (
                    <View style={[s.metaRow, { marginTop: 0 }]}>
                      <Bike size={15} color={colors.textSecondary} />
                      <Text style={s.metaText}>{r.time}</Text>
                    </View>
                  ) : null}
                  {r.veg ? (
                    <View style={s.vegBadge}>
                      <Leaf size={13} color={colors.success} />
                      <Text style={s.vegBadgeText}>Pure veg</Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
              {r.offer ? (
                <View style={s.offerStrip}>
                  <BadgePercent size={16} color={colors.verticals.food.ink} />
                  <Text style={s.offerLine} numberOfLines={2}>{r.offer}</Text>
                </View>
              ) : null}
              {closed ? (
                <Text style={s.closedNote}>
                  Closed now. This restaurant is not taking orders right now, but you can still
                  look at the menu.
                </Text>
              ) : null}
            </View>
          </View>
        }
        ListFooterComponent={rows.length <= 1 && menuReq.data?.dishes?.length && filtering ? (
          <EmptyState
            icon={Search}
            compact
            title="No dish matches"
            body="Try a different name, or switch off Veg only."
            actionLabel="Clear"
            onAction={() => { setQuery(''); setVegOnly(false); }}
          />
        ) : null}
        ListEmptyComponent={
          menuReq.loading && !menuReq.data ? (
            <View
              style={{ gap: 12 }}
              accessibilityRole="progressbar"
              accessibilityLabel="Loading menu"
            >
              {[0, 1, 2, 3].map(i => (
                <Skeleton key={i} height={130} rounded={radius.lg} />
              ))}
            </View>
          ) : menuReq.error && !menuReq.data ? (
            <ErrorState
              title="Could not load the menu"
              body={menuReq.error}
              onAction={menuReq.reload}
            />
          ) : menuReq.data?.dishes?.length && filtering ? (
            <EmptyState
              icon={Search}
              compact
              title="No dish matches"
              body="Try a different name, or switch off Veg only."
              actionLabel="Clear"
              onAction={() => { setQuery(''); setVegOnly(false); }}
            />
          ) : (
            <EmptyState
              icon={Store}
              compact
              title="Menu not ready"
              body="This restaurant has not added any dishes yet."
            />
          )
        }
        renderItem={renderRow}
      />
      {scrolled ? (
        <View style={[s.topBar, { height: barH, paddingTop: insets.top }]}>
          <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.barBtn}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
          <Text style={s.barTitle} numberOfLines={1}>{r.name}</Text>
          <Press onPress={shareStore} accessibilityRole="button" accessibilityLabel="Share this restaurant" style={s.barBtn}>
            <Share2 size={20} color={colors.text} />
          </Press>
        </View>
      ) : null}
      {heads.length > 0 ? (
        <Press
          onPress={() => setMenuOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Open menu categories"
          style={[s.menuFab, { bottom: (cartCount > 0 ? 96 : 24) + inset }]}
        >
          <UtensilsCrossed size={20} color={colors.onPrimary} />
          <Text style={s.menuFabText}>Menu</Text>
        </Press>
      ) : null}
      <FloatingCartBar bottomOffset={16 + inset} />
      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)} title="Menu Categories">
        <View style={{ paddingBottom: 16 }}>
          {heads.map((h, i) => (
            <Press
              key={h.title}
              onPress={() => {
                setMenuOpen(false);
                setTimeout(() => jumpTo(h.title), 260);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${h.title}, ${h.count} dishes`}
              style={[s.sheetRow, i > 0 && s.sheetRowLine]}
            >
              <Text style={s.sheetRowText} numberOfLines={1}>{h.title}</Text>
              <View style={s.sheetCount}>
                <Text style={s.sheetCountText}>{h.count}</Text>
              </View>
            </Press>
          ))}
        </View>
      </BottomSheet>
      <CustomizeSheet
        dish={choosing}
        store={store}
        visible={!!choosing}
        onClose={() => setChoosing(null)}
      />
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  chip: {
    paddingHorizontal: 16,
    height: 34,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 13, fontWeight: '500', color: colors.text },
  promo: {
    height: 120,
    borderRadius: radius.md,
    overflow: 'hidden',
    padding: 14,
    justifyContent: 'center',
  },
  promoChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: colors.onPrimary,
    backgroundColor: colors.onDarkSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginBottom: 6,
  },
  promoChipText: { color: colors.onPrimary, fontSize: 10, fontWeight: '600' },
  promoTitle: { color: colors.onPrimary, fontSize: 22, fontWeight: '700' },
  promoSub: { color: colors.onPrimary, fontSize: 12, marginTop: 2 },
  h: {
    fontSize: 18,
    fontWeight: '600',
    color: colors.text,
    marginTop: 20,
    marginBottom: 10,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  empty: { color: colors.muted, textAlign: 'center', paddingVertical: 24 },
  cuisine: { width: 58, height: 58, borderRadius: 29 },
  cuisineOn: { borderWidth: 2, borderColor: colors.primary },
  cuisineIcon: { backgroundColor: colors.chipBg, alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, overflow: 'hidden', ...shadow },
  cardImg: { width: '100%', height: 90 },
  cardBadge: { position: 'absolute', left: 6, top: 6, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  cardBadgeText: { color: '#fff', fontSize: 9, fontWeight: '600' },
  cardName: { fontSize: 13, fontWeight: '600', color: colors.text },
  cardTags: { fontSize: 10, color: colors.muted, marginTop: 2 },
  cardMeta: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 6 },
  cardMetaText: { fontSize: 10, color: colors.muted, flexShrink: 1 },
  closedNote: { fontSize: 12, color: colors.danger, marginTop: 8 },
  secRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, marginTop: 16, paddingBottom: 4, borderBottomWidth: 1, borderBottomColor: colors.borderLight },
  secBar: { width: 4, height: 20, borderRadius: 2, backgroundColor: colors.verticals.food.color },
  secTitle: { flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '800', color: colors.text, letterSpacing: -0.2 },
  heroBtns: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.overlay },
  heroHeart: { position: 'relative', top: 0, right: 0, width: 44, height: 44, borderRadius: 22, backgroundColor: colors.overlay },
  heroRating: { position: 'absolute', right: 16, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 14, paddingVertical: 8, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, backgroundColor: colors.bg },
  heroRatingNum: { fontSize: 14, fontWeight: '700', color: colors.text },
  heroRatingCount: { fontSize: 12, color: colors.textSecondary },
  logoWrap: { marginTop: -40, marginLeft: 16, width: 72, height: 72, borderRadius: radius.md, padding: 3, backgroundColor: colors.bg, ...shadow },
  logo: { width: 56, height: 56, borderRadius: 14, backgroundColor: colors.chipBg },
  // Foodie-style summary card under the photo
  summaryCard: { marginTop: -28, marginHorizontal: 16, padding: 16, paddingTop: 20, gap: 14, borderRadius: 24, overflow: 'hidden', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight, shadowColor: '#0F172A', shadowOpacity: 0.1, shadowRadius: 20, shadowOffset: { width: 0, height: 12 }, elevation: 6 },
  summaryBar: { position: 'absolute', left: 0, right: 0, top: 0, height: 5 },
  summaryTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  summaryMid: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  summaryFoot: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, minWidth: 0 },
  metaText: { fontSize: 14, lineHeight: 20, color: colors.textSecondary, flexShrink: 1 },
  ratingCol: { alignItems: 'center' },
  ratingPill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: colors.success },
  ratingPillText: { fontSize: 13, fontWeight: '700', color: colors.onPrimary },
  ratingsCount: { marginTop: 4, fontSize: 11, color: colors.textSecondary, textAlign: 'center' },
  openBadge: { borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5 },
  openBadgeText: { fontSize: 11, lineHeight: 14, fontWeight: '700', color: colors.onPrimary },
  vegBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, height: 26, borderRadius: radius.pill, backgroundColor: colors.greenLight },
  vegBadgeText: { fontSize: 12, fontWeight: '700', color: colors.success },
  offerStrip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14, backgroundColor: colors.verticals.food.tint, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.verticals.food.color },
  infoRow: { gap: 8, paddingTop: 12, paddingRight: 16 },
  infoChip: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 10, borderRadius: radius.pill, backgroundColor: colors.chipBg },
  infoChipText: { fontSize: 12, fontWeight: '500', color: colors.textSecondary },
  offerLine: { flex: 1, fontSize: 13, fontWeight: '700', color: colors.verticals.food.ink },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, backgroundColor: colors.bg, borderBottomWidth: 1, borderBottomColor: colors.borderLight, zIndex: 10 },
  barBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  barTitle: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text, textAlign: 'center' },
  // Foodie's floating Menu pill (dark grey, icon + word)
  menuFab: { position: 'absolute', right: 16, height: 48, paddingHorizontal: 20, borderRadius: 24, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.floatingPill, borderWidth: 1, borderColor: colors.onDarkSoft, boxShadow: colors.floatingShadow },
  menuFabText: { fontSize: 16, fontWeight: '600', letterSpacing: 0.3, color: colors.onPrimary },
  sheetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 52, paddingHorizontal: 4 },
  sheetRowLine: { borderTopWidth: 1, borderTopColor: colors.borderLight },
  sheetRowText: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  sheetCount: { minWidth: 32, height: 28, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryGlow },
  sheetCountText: { fontSize: 13, fontWeight: '700', color: colors.primary },
  controls: { marginHorizontal: -16, paddingHorizontal: 16, paddingBottom: 10, backgroundColor: colors.surface, gap: 12, borderBottomWidth: 1, borderBottomColor: colors.borderLight },
  ctrlRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, height: 46, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  searchInput: { flex: 1, fontSize: 14, color: colors.text, paddingVertical: 0 },
  vegToggle: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, paddingLeft: 2 },
  vegToggleText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  vegSwitch: { width: 36, height: 22, borderRadius: 11, padding: 2 },
  vegKnob: { width: 18, height: 18, borderRadius: 9, backgroundColor: colors.surface },
  vegChip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  vegChipText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  catRow: { gap: 8, paddingRight: 16 },
  catChipInner: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  catChip: { paddingHorizontal: 14, height: 36, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  catChipOn: { backgroundColor: colors.verticals.food.tint, borderColor: colors.verticals.food.color },
  catChipText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  catChipTextOn: { color: colors.verticals.food.ink, fontWeight: '700' },
  dishMrp: { fontSize: 11, fontWeight: '500', color: colors.muted, textDecorationLine: 'line-through' },
  dishDesc: { fontSize: 13, lineHeight: 18, color: colors.textSecondary, marginTop: 6 },
  dishSave: { fontSize: 12, fontWeight: '600', color: colors.success, marginTop: 2 },
  cuisineText: {
    fontSize: 11,
    color: colors.text,
    textAlign: 'center',
    marginTop: 6,
  },
  restName: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: -0.3,
  },
  restTags: { fontSize: 12, color: colors.muted, marginTop: 2 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8 },
  // Foodie dish row: no box, a hairline under each dish, the photo on the right with ADD overlapping its bottom edge
  dish: {
    flexDirection: 'row',
    gap: 16,
    paddingVertical: 18,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  dishText: { flex: 1, justifyContent: 'center' },
  dishMedia: { width: 124, paddingBottom: 18, justifyContent: 'center' },
  dishImg: { width: 124, height: 124, borderRadius: 18 },
  addOver: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  addPlain: { alignItems: 'center' },
  dishName: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '700',
    color: colors.text,
    marginTop: 6,
  },
  dishPrice: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
    marginTop: 4,
  },
  vegDot: {
    width: 16,
    height: 16,
    borderWidth: 2,
    borderRadius: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vegInner: { width: 7, height: 7, borderRadius: 4 },
});
