import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { ShoppingBasket, ArrowRight, Search } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import { useBottomSpace } from '../utils/safeArea';
import { useAsync } from '../hooks/useAsync';
import { getQcCatalog, listStores, pointKey } from '../api/commerce';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import { SharedPhoto, openWithPhoto } from '../components/SharedPhoto';
import { Reveal } from '../components/Premium';
import { SearchBox } from '../components/Common';
import { Skeleton, EmptyState, ErrorState } from '../components/Kit';
import { usePullRefresh } from '../hooks/usePullRefresh';
import AppRefreshControl from '../components/AppRefreshControl';

const COLS = 3;
const GAP = 10;
const PAD = 16;

/**
 * The Category tab of the Dailyneeds bottom bar: a "shop everything" banner, a store chooser, a search over the categories and products, and every category as a card
 * with its photo, name and how many products it holds. A tap opens the Grocery list on that category. The categories come from the same
 * store catalogue (and cache) the Grocery screen uses, so this opens without a new request.
 */
export default function CategoryScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('grocery');
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { tabTop } = useBottomSpace();
  const { width } = useWindowDimensions();
  // '' = all stores: the default (first open) store's catalogue, as before; a chosen seller loads its own catalogue
  const [sellerId, setSellerId] = useState('');
  const { point } = useDeliveryPoint(true); // only stores that serve the delivery point
  const pkey = pointKey(point);
  const sellers = useAsync(`qc:sellers:${pkey}`, () => listStores('qc', { limit: 10, point }));
  const catalog = useAsync(sellerId ? `qc:catalog:${sellerId}` : `qc:catalog:@${pkey}`, () => getQcCatalog(sellerId || undefined, point));
  // another address: a store chosen for the earlier one may not deliver here
  useEffect(() => { setSellerId(''); }, [pkey]);
  const pull = usePullRefresh(() => [catalog.reload(), sellers.reload()]);
  const [q, setQ] = useState('');
  const card = Math.floor((width - PAD * 2 - GAP * (COLS - 1)) / COLS);
  const picH = card; // a square photo
  // a soft tint behind each category's count chip, taken from the theme so light, dark and the accent all apply
  const tints = [colors.green, colors.blueBright, colors.purple, colors.gold, colors.danger];

  const products = useMemo(() => catalog.data?.products || [], [catalog.data]);
  const cats = useMemo(() => {
    const by = new Map(); // in the order the seller lists them
    for (const p of products) {
      if (!p.category) continue;
      const c = by.get(p.category) || { name: p.category, image: '', count: 0 };
      if (!c.image && p.image) c.image = p.image;
      c.count += 1;
      by.set(p.category, c);
    }
    return [...by.values()];
  }, [products]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? cats.filter(c => c.name.toLowerCase().includes(needle)) : cats;
  // the search also finds products by name (shown under the matching categories)
  const foundProducts = useMemo(
    () => (needle ? products.filter(p => p.name.toLowerCase().includes(needle)).slice(0, 20) : []),
    [products, needle],
  );

  const loading = catalog.loading && !catalog.data;
  const failed = !!catalog.error && !catalog.data;
  const storeId = catalog.data?.store?.id;
  const heroPhotos = products.filter(p => p.image).slice(0, 3);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 12 }}>
      <View style={s.head}>
        <Text style={s.title}>Categories</Text>
        {cats.length > 0 ? <Text style={s.sub}>{`${cats.length} categories · ${products.length} products`}</Text> : null}
      </View>
      <ScrollView
        refreshControl={<AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: tabTop + 56 }}
      >
        <SearchBox placeholder="Search categories or products" value={q} onChangeText={setQ} />

        {(sellers.data || []).length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.sellerRow} keyboardShouldPersistTaps="handled">
            {[{ id: '', name: 'All stores' }, ...(sellers.data || [])].map(sl => {
              const on = sellerId === sl.id;
              return (
                <Press
                  key={sl.id || 'all'}
                  onPress={() => setSellerId(sl.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={sl.name}
                  style={[s.sellerChip, on && { backgroundColor: v.color, borderColor: v.color }]}
                >
                  <Text style={[s.sellerText, on && { color: v.onColor }]} numberOfLines={1}>{sl.name}</Text>
                </Press>
              );
            })}
          </ScrollView>
        ) : null}

        {loading ? (
          <View style={[s.grid, { marginTop: 16 }]} accessibilityRole="progressbar" accessibilityLabel="Loading categories">
            {[0, 1, 2, 3, 4, 5].map(i => (
              <Skeleton key={i} width={card} height={picH + 44} rounded={radius.lg} />
            ))}
          </View>
        ) : failed ? (
          <ErrorState title="Could not load categories" body={catalog.error} onAction={catalog.reload} compact />
        ) : cats.length === 0 ? (
          <EmptyState icon={ShoppingBasket} title={catalog.data?.message ? 'Not delivering here yet' : 'No categories yet'} body={catalog.data?.message || 'Products will show up here soon.'} compact />
        ) : (
          <>
            {!needle ? (
              <Press
                feel
                onPress={() => nav.navigate('Grocery', storeId ? { storeId } : undefined)}
                accessibilityRole="button"
                accessibilityLabel={`Shop all ${products.length} products`}
                style={s.heroWrap}
              >
                <LinearGradient colors={[v.color, v.dark]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.hero}>
                  <View style={s.heroText}>
                    <Text style={[s.heroTitle, { color: v.onColor }]}>Shop all products</Text>
                    <Text style={[s.heroSub, { color: v.onColor }]}>{`${products.length} items from this store`}</Text>
                  </View>
                  <View style={s.heroPics}>
                    {heroPhotos.map((p, i) => (
                      <NetImage key={p.id} uri={p.image} style={[s.heroPic, { marginLeft: i === 0 ? 0 : -14, zIndex: 3 - i }]} />
                    ))}
                  </View>
                  <ArrowRight size={18} color={v.onColor} style={{ marginLeft: 10 }} />
                </LinearGradient>
              </Press>
            ) : null}

            {shown.length === 0 && foundProducts.length === 0 ? (
              <EmptyState icon={Search} title="Nothing found" body={`No category or product matches "${q.trim()}".`} actionLabel="Clear search" onAction={() => setQ('')} compact />
            ) : shown.length === 0 ? null : (
              <View style={s.grid}>
                {shown.map((c, i) => {
                  const tint = tints[i % tints.length];
                  return (
                    <Reveal key={c.name} index={i} style={{ width: card }}>
                      <Press
                        feel
                        onPress={() => nav.navigate('Grocery', storeId ? { cat: c.name, storeId } : { cat: c.name })}
                        accessibilityRole="button"
                        accessibilityLabel={`${c.name}, ${c.count} products`}
                        style={[s.card, { width: card }]}
                      >
                        <View style={[s.pic, { height: picH, backgroundColor: tint + '1A' }]}>
                          {c.image ? <NetImage uri={c.image} style={{ width: card, height: picH }} resizeMode="cover" /> : <ShoppingBasket size={26} color={tint} />}
                        </View>
                        <View style={s.cardBody}>
                          <Text style={s.name} numberOfLines={2}>{c.name}</Text>
                          <Text style={[s.countText, { color: tint }]}>{`${c.count} items`}</Text>
                        </View>
                      </Press>
                    </Reveal>
                  );
                })}
              </View>
            )}

            {foundProducts.length > 0 ? (
              <>
                <Text style={s.sec}>{`Products (${foundProducts.length})`}</Text>
                {foundProducts.map(p => (
                  <Press
                    key={p.id}
                    feel
                    onPress={() => openWithPhoto(p.id, `catprod-${p.id}`, p.image, () => nav.navigate('Dish', { id: p.id, storeId, dish: p, vertical: 'qc' }))}
                    accessibilityRole="button"
                    accessibilityLabel={`${p.name}, ${p.price} rupees`}
                    style={s.prodRow}
                  >
                    {p.image ? <SharedPhoto tag={`catprod-${p.id}`}><NetImage uri={p.image} style={s.prodImg} /></SharedPhoto> : <View style={[s.prodImg, s.pic]}><ShoppingBasket size={20} color={colors.muted} /></View>}
                    <View style={s.prodMid}>
                      <Text style={s.prodName} numberOfLines={1}>{p.name}</Text>
                      <Text style={s.prodSub} numberOfLines={1}>{[p.unit, p.category].filter(Boolean).join(' · ')}</Text>
                    </View>
                    <Text style={s.prodPrice}>{`₹${p.variants?.length ? p.variants[0].price : p.price}`}</Text>
                  </Press>
                ))}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    head: { paddingHorizontal: PAD, marginBottom: 14 },
    title: { fontSize: 20, fontWeight: '800', color: colors.text },
    sub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginTop: 4 },
    heroWrap: { marginTop: 12, marginBottom: 14, borderRadius: radius.lg, ...shadow },
    hero: { borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
    heroText: { flex: 1 },
    heroTitle: { fontSize: 16, fontWeight: '800' },
    heroSub: { fontSize: 12, marginTop: 2, opacity: 0.9 },
    heroPics: { flexDirection: 'row', alignItems: 'center' },
    heroPic: { width: 40, height: 40, borderRadius: 20, borderWidth: 2, borderColor: colors.surface, backgroundColor: colors.borderLight },
    card: { backgroundColor: colors.surface, borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: colors.borderLight },
    pic: { alignItems: 'center', justifyContent: 'center' },
    cardBody: { paddingHorizontal: 8, paddingVertical: 8, minHeight: 56 },
    name: { fontSize: 12, fontWeight: '700', color: colors.text },
    countText: { fontSize: 11, fontWeight: '600', marginTop: 2 },
    sellerRow: { gap: 8, paddingTop: 12 },
    sellerChip: { minHeight: 44, maxWidth: 200, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    sellerText: { fontSize: 13, fontWeight: '600', color: colors.text },
    sec: { fontSize: 13, fontWeight: '700', color: colors.textSecondary, letterSpacing: 0.4, textTransform: 'uppercase', marginTop: 18, marginBottom: 8 },
    prodRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, padding: 8, marginBottom: 8, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight },
    prodImg: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: colors.chipBg },
    prodMid: { flex: 1 },
    prodName: { fontSize: 14, fontWeight: '700', color: colors.text },
    prodSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    prodPrice: { fontSize: 14, fontWeight: '800', color: colors.text },
  });
