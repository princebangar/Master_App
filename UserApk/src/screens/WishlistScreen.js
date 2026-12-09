import React, { useState, useMemo } from 'react';
import { View, Text, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Heart, Store, UtensilsCrossed, ShoppingBasket, LayoutGrid } from 'lucide-react-native';
import PageHeader from '../components/PageHeader';
import { radius, useTheme, useThemedStyles } from '../theme';
import { useBottomSpace } from '../utils/safeArea';
import { useWishlist } from '../navigation/WishlistContext';
import { useCartFor, lineId } from '../navigation/CartContext';
import { useFocusedService } from '../navigation/activeService';
import CustomizeSheet from '../components/CustomizeSheet';
import { getMenu } from '../api/commerce';
import { useToast } from '../components/Kit';
import FloatingCartBar from '../components/FloatingCartBar';
import { FilterChip, GroupTitle, ProductTile, StoreRow, EmptyWishlist } from '../components/WishlistParts';
import { playAdd } from '../utils/cartFly';

// The wishlist follows the service the customer is in: Food shows restaurants and dishes only, Dailyneeds shows sellers and products only.
// Services has nothing yet, so it is not listed.
const FOOD_TYPES = ['restaurant', 'food'];
// the filter pills appear only when more than one kind is saved: everything, the dishes / products, or the stores
const tabsFor = isGrocery => [
  { key: 'all', label: 'All', icon: LayoutGrid },
  { key: 'item', label: isGrocery ? 'Products' : 'Dishes', icon: isGrocery ? ShoppingBasket : UtensilsCrossed },
  { key: 'store', label: 'Stores', icon: Store },
];
const GAP = 12;
const isStore = i => i.type === 'restaurant' || i.type === 'seller';
const EMPTY = {
  all: { food: 'Save your favorite restaurants and dishes here!', grocery: 'Save your daily essentials and sellers here!' },
  store: 'Tap the heart on a store to keep it here.',
  item: 'Tap the heart on an item to keep it here.',
};

export default function WishlistScreen() {
  const { tabTop } = useBottomSpace();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { items: allItems, removeWishlist, restoreWishlist } = useWishlist();
  const service = useFocusedService();
  const isGrocery = service === 'grocery';
  const TABS = tabsFor(isGrocery);
  const { width } = useWindowDimensions();
  const tileW = Math.floor((width - 32 - GAP) / 2);
  const items = useMemo(
    () => allItems.filter(i => (isGrocery ? i.type === 'grocery' || i.type === 'seller' : FOOD_TYPES.includes(i.type))),
    [allItems, isGrocery],
  );
  // this service's own cart (it does not change when Home switches service, so the hidden Wishlist is not re-drawn on every switch)
  const { add, dec, qtyOfItem, items: cartItems } = useCartFor(service);
  const [activeTab, setActiveTab] = useState('all');

  const toast = useToast();
  const onRemoveItem = item => {
    removeWishlist(item.id);
    toast.show(`${item.name || 'Item'} removed from your wishlist`, { action: { label: 'Undo', onPress: () => restoreWishlist(item) } });
  };
  const [choosing, setChoosing] = useState(null); // { dish, store }: the size / add-on sheet, opened here, not on another screen
  const [loadingId, setLoadingId] = useState('');
  // A dish with sizes or add-ons: its full details are fetched and the choice sheet opens right here. Nothing navigates away.
  const askChoice = async item => {
    if (loadingId) return;
    setLoadingId(item.id);
    try {
      const vertical = item.vertical === 'qc' ? 'qc' : 'food';
      const menu = await getMenu(vertical, item.storeId);
      const dish = (menu.dishes || []).find(d => String(d.id) === String(item.id));
      if (!dish) {
        toast.show('This item is not available right now.', { tone: 'error' });
        return;
      }
      setChoosing({ dish, store: { id: item.storeId, name: item.shop || menu.name || '', vertical } });
    } catch (err) {
      toast.show(err?.message || 'Could not load this item. Please try again.', { tone: 'error' });
    } finally {
      setLoadingId('');
    }
  };
  const addToCart = (item, e) => {
    if (!item.storeId) {
      toast.show('Open this item from its shop to add it.', { tone: 'info' });
      return;
    }
    if (item.choose) {
      askChoice(item);
      return;
    }
    add({
      id: lineId({ itemId: item.id }),
      itemId: item.id,
      name: item.name,
      price: item.price,
      image: item.image,
      source: item.type === 'food' ? 'food' : 'grocery',
      vertical: item.vertical || 'food',
      shop: item.shop,
      storeId: item.storeId,
    });
    playAdd(e, { color: colors.primary, image: item.image });
  };

  const filteredItems = useMemo(() => (activeTab === 'all' ? items : items.filter(item => (activeTab === 'store' ? isStore(item) : !isStore(item)))), [items, activeTab]);
  const stores = filteredItems.filter(isStore);
  const products = filteredItems.filter(i => !isStore(i));
  const countOf = key => (key === 'all' ? items.length : items.filter(i => (key === 'store' ? isStore(i) : !isStore(i))).length);
  const kinds = (items.some(isStore) ? 1 : 0) + (items.some(i => !isStore(i)) ? 1 : 0);

  // opens the dish / product page; a store opens its own page, as before
  const openItem = item => {
    if (!item.storeId) {
      toast.show('Open this item from its shop to view it.', { tone: 'info' });
      return;
    }
    nav.navigate('Dish', { id: item.id, storeId: item.storeId, vertical: item.type === 'grocery' ? 'qc' : 'food' });
  };
  const openStore = item => (item.type === 'seller' ? nav.navigate('Grocery', { storeId: item.storeId }) : nav.navigate('Restaurant', { id: item.storeId }));
  const stepDown = item => {
    const lines = cartItems.filter(i => i.itemId === item.id);
    if (lines.length) dec(lines[lines.length - 1].id);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageHeader
        title="Wishlist"
        subtitle="Your saved favourites"
        right={
          <View style={s.countPill}>
            <Heart size={16} color={colors.danger} fill={colors.danger} />
            <Text style={s.countPillText}>{items.length}</Text>
          </View>
        }
      />

      {kinds > 1 ? (
        <View style={s.chipsWrap}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>
            {TABS.map(tab => (
              <FilterChip key={tab.key} label={tab.label} Icon={tab.icon} count={countOf(tab.key)} on={activeTab === tab.key} onPress={() => setActiveTab(tab.key)} />
            ))}
          </ScrollView>
        </View>
      ) : null}

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: tabTop + 60 }}
      >
        {filteredItems.length === 0 ? (
          <EmptyWishlist
            title={items.length === 0 ? 'Your wishlist is empty' : 'Nothing saved here yet'}
            body={items.length === 0 ? EMPTY.all[isGrocery ? 'grocery' : 'food'] : EMPTY[activeTab]}
            onExplore={() => nav.navigate('Home')}
          />
        ) : (
          <>
            {stores.length > 0 ? (
              <>
                {activeTab === 'all' && products.length > 0 ? <GroupTitle>Saved stores</GroupTitle> : <View style={{ height: 12 }} />}
                {stores.map((item, idx) => (
                  <StoreRow key={item.id} item={item} index={idx} onOpen={() => openStore(item)} onRemove={() => onRemoveItem(item)} />
                ))}
              </>
            ) : null}
            {products.length > 0 ? (
              <>
                {activeTab === 'all' && stores.length > 0 ? <GroupTitle>{isGrocery ? 'Saved products' : 'Saved dishes'}</GroupTitle> : <View style={{ height: 4 }} />}
                <View style={s.grid}>
                  {products.map((item, idx) => (
                    <ProductTile
                      key={item.id}
                      item={item}
                      index={idx}
                      width={tileW}
                      qty={qtyOfItem(item.id)}
                      adding={loadingId === item.id}
                      onOpen={() => openItem(item)}
                      onRemove={() => onRemoveItem(item)}
                      onAdd={e => addToCart(item, e)}
                      onDec={() => stepDown(item)}
                    />
                  ))}
                </View>
              </>
            ) : null}
          </>
        )}
      </ScrollView>

      <FloatingCartBar bottomOffset={tabTop + 10} />

      <CustomizeSheet dish={choosing?.dish || null} store={choosing?.store || null} visible={!!choosing} onClose={() => setChoosing(null)} />
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  countPill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.surface },
  countPillText: { fontSize: 16, fontWeight: '800', color: colors.text },
  chipsWrap: { paddingTop: 4, paddingBottom: 4 },
  chips: { gap: 8, paddingHorizontal: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
});
