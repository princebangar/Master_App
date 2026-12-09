import React, { useEffect, useMemo, useState } from 'react';
import AddFab from './AddFab';
import { ActivityIndicator, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from './AppText';
import { Flame, Leaf, UtensilsCrossed } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { fetchStore99 } from '../api/restaurant';
import { Skeleton } from './Skeleton';
import DishSheet from './DishSheet';
import ConfirmSheet from './ConfirmSheet';
import { DetailSheet, FilterChips, GreenSwitch, MINT, RowActions, useMint, SearchBar, StatusChips, Thumb, VegMark } from './InvKit';
import { fs, lh, fw } from '../theme/typography';

const MEAL_NAMES = { breakfast: 'Breakfast', lunch: 'Lunch', snacks: 'Snacks', dinner: 'Dinner', late_night: 'Late night' };
/** "Mon, Tue · Lunch, Dinner" for a dish that is served only on some days or at some meals; empty when it is served always. */
const servingOf = it => [
  (it.availableDays || []).map(d => d.slice(0, 3)).join(', '),
  (it.mealTimes || []).map(k => MEAL_NAMES[k]).filter(Boolean).join(', '),
].filter(Boolean).join(' · ');

/** Where a dish stands: new ones wait for the admin, and so does a change to a live one (which keeps selling as it is meanwhile). */
const chipsOf = (item, colors, storeName) => {
  const out = [];
  if (item.showIn99Store === true && Number(item.store99Price) > 0) out.push({ label: `${storeName} ₹${item.store99Price}`, color: colors.primary, bg: colors.primaryLight });
  if (item.approvalStatus === 'pending') out.push({ label: 'Pending approval', color: colors.warning, bg: colors.warningLight });
  if (item.approvalStatus === 'rejected') out.push({ label: 'Not approved', color: colors.danger, bg: colors.dangerLight });
  if (item.review?.status === 'pending') out.push({ label: 'Changes in review', color: colors.warning, bg: colors.warningLight });
  if (item.review?.status === 'rejected') out.push({ label: 'Changes not approved', color: colors.danger, bg: colors.dangerLight });
  return out;
};

/**
 * The owner's dishes as cards: picture, name with its veg mark, a line about it, the price, an on / off switch and view / edit / delete.
 * With `categoryId` only that category's dishes show. Combos have their own screen, so they are left out here.
 */
export default function ItemsPanel({ loading, categoryId }) {
  const { colors, isDark } = useTheme();
  const M = useMint();
  const s = useMemo(() => createStyles(isDark, colors, M), [isDark, colors, M]);
  const { menuItems, toggleItemStock, removeDish } = useRestaurant();
  const [dish, setDish] = useState({ open: false, item: null });
  const [view, setView] = useState(null);
  const [ask, setAsk] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all'); // all | veg | nonveg
  const [status, setStatus] = useState('all'); // all | active | inactive
  const [storeName, setStoreName] = useState('99 Store');
  useEffect(() => {
    let alive = true;
    fetchStore99().then(r => { if (alive && r?.store?.name) setStoreName(r.store.name); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const inScope = useMemo(
    () => menuItems.filter(i => i.isCombo !== true && (!categoryId || String(i.categoryId) === String(categoryId) || String(i.rawCategoryId) === String(categoryId))),
    [menuItems, categoryId],
  );
  const q = query.trim().toLowerCase();
  const shown = inScope.filter(i => (kind === 'all' || (kind === 'veg' ? i.isVeg : !i.isVeg)) && (status === 'all' || (status === 'active') === !!i.inStock) && (!q || i.name.toLowerCase().includes(q)));

  const doRemove = async () => {
    const it = ask;
    setAsk(null);
    if (!it) return;
    setRemoving(it.id);
    try { await removeDish(it.id); } finally { setRemoving(null); }
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 120, gap: 14 }}>
        <SearchBar value={query} onChangeText={setQuery} placeholder="Search food items..." />
        <FilterChips
          value={kind}
          onChange={setKind}
          items={[
            { id: 'all', label: `All (${inScope.length})` },
            { id: 'veg', label: 'Veg', icon: <Leaf color="#16A34A" size={16} fill="#16A34A" /> },
            { id: 'nonveg', label: 'Non-Veg', icon: <Flame color="#F97316" size={16} fill="#F97316" /> },
          ]}
        />
        <FilterChips value={status} onChange={setStatus} items={[{ id: 'all', label: 'All' }, { id: 'active', label: 'Active' }, { id: 'inactive', label: 'Inactive' }]} />

        {loading ? [0, 1, 2, 3].map(i => (
          <View key={i} style={s.card}><Skeleton width={76} height={76} radius={14} /><View style={{ flex: 1, gap: 8 }}><Skeleton width="60%" height={14} radius={4} /><Skeleton width="80%" height={11} radius={4} /><Skeleton width="30%" height={14} radius={4} /></View></View>
        )) : !shown.length ? (
          <View style={s.empty}>
            <UtensilsCrossed color={colors.textMuted} size={30} />
            <AppText style={[s.emptyTitle, { color: colors.text }]}>{inScope.length ? 'No item matches' : 'No items yet'}</AppText>
            <AppText style={[s.emptyText, { color: colors.textSecondary }]}>{inScope.length ? 'Try another name or filter.' : 'Add a dish and it shows up here.'}</AppText>
          </View>
        ) : shown.map(item => (
          <View key={item.id} style={s.card}>
            <Thumb uri={item.image} size={76} radius={14} fallback={<UtensilsCrossed color={M.main} size={22} />} />
            <View style={s.body}>
              <View style={s.top}>
                <View style={s.nameWrap}>
                  <AppText style={[s.name, { color: colors.text }]} numberOfLines={2}>{item.name} <VegInline veg={item.isVeg} /></AppText>
                </View>
                <GreenSwitch value={item.inStock} onValueChange={() => toggleItemStock(item.id)} label={`${item.name} ${item.inStock ? 'available' : 'turned off'}`} />
              </View>
              {!!item.description && <AppText style={[s.desc, { color: colors.textSecondary }]} numberOfLines={1}>{item.description}</AppText>}
              {!!servingOf(item) && <AppText style={[s.desc, { color: M.main, fontWeight: '700' }]} numberOfLines={1}>{servingOf(item)}</AppText>}
              <StatusChips chips={chipsOf(item, colors, storeName)} />
              <View style={s.bottom}>
                <AppText style={[s.price, { color: colors.text }]}>{`₹${item.price}`}</AppText>
                {removing === item.id ? <ActivityIndicator color={colors.danger} /> : (
                  <RowActions name={item.name} onView={() => setView(item)} onEdit={() => setDish({ open: true, item })} onDelete={() => setAsk(item)} />
                )}
              </View>
            </View>
          </View>
        ))}
      </ScrollView>

      <AddFab style={{ right: 4 }} onPress={() => setDish({ open: true, item: null })} label="New item" />

      <DishSheet visible={dish.open} item={dish.item} onClose={() => setDish({ open: false, item: null })} />
      <DetailSheet
        visible={!!view}
        title={view?.name || ''}
        image={view?.image}
        price={view?.price}
        description={view?.description}
        chips={view ? chipsOf(view, colors, storeName) : []}
        fallback={<UtensilsCrossed color={M.main} size={26} />}
        rows={view ? [
          { label: 'Category', value: view.categoryName || '–' },
          { label: 'Type', value: view.isVeg ? 'Veg' : 'Non-veg' },
          { label: 'Status', value: view.inStock ? 'Available' : 'Turned off' },
          { label: 'Served', value: servingOf(view) || 'Every day, all day' },
          { label: 'Sold so far', value: `${view.ordersCount || 0}` },
          // The admin's reason for turning the change down: without it the owner only sees a red badge and has to guess.
          ...(view.review?.status === 'rejected' && view.review?.rejectionReason ? [{ label: 'Why not approved', value: String(view.review.rejectionReason) }] : []),
        ] : []}
        onClose={() => setView(null)}
      />
      <ConfirmSheet
        visible={!!ask}
        danger
        title="Delete this item?"
        message={`${ask?.name || ''} will be removed from your menu.`}
        confirmLabel="Delete"
        cancelLabel="Keep it"
        onConfirm={doRemove}
        onClose={() => setAsk(null)}
      />
    </View>
  );
}

// The veg mark sits right after the name, in the same line.
const VegInline = ({ veg }) => <View style={{ transform: [{ translateY: 2 }] }}><VegMark veg={veg} /></View>;

const createStyles = (isDark, colors, M) =>
  StyleSheet.create({
    card: { flexDirection: 'row', gap: 12, padding: 12, borderRadius: 20, backgroundColor: isDark ? colors.cardBg : '#FFFFFF', borderWidth: 1, borderColor: isDark ? colors.cardBorder : M.line, shadowColor: M.deep, shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
    body: { flex: 1, minHeight: 76 },
    top: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
    nameWrap: { flex: 1 },
    name: { fontSize: fs.body, fontWeight: fw.semibold, lineHeight: lh.body },
    desc: { fontSize: fs.label, marginTop: 1 },
    bottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto', paddingTop: 8 },
    price: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
    empty: { alignItems: 'center', gap: 6, paddingVertical: 40 },
    emptyTitle: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
    emptyText: { fontSize: fs.label },
  });
