import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { Minus, Plus, Check } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
import { BottomSheet, Btn } from './Kit';
import { useAsync } from '../hooks/useAsync';
import { getAddons } from '../api/commerce';
import { useCart, lineId } from '../navigation/CartContext';
import { formatINR, unitPrice } from '../utils/pricing';
import { haptic } from '../utils/haptics';

/** The cart line for a dish with the chosen size and add-ons. `price` is the unit price (size + add-ons), shown only. */
export const toCartItem = (dish, store, { variant = null, addons = [] } = {}) => {
  const base = variant ? variant.price : dish.price;
  const extra = addons.reduce((n, a) => n + a.price, 0);
  const addonIds = addons.map(a => a.id);
  const key = { itemId: dish.id, variantId: variant?.id || '', addonIds, store99: !!dish.store99 };
  return {
    id: lineId(key),
    itemId: dish.id,
    variantId: variant?.id || '',
    addonIds,
    name: variant ? `${dish.name} (${variant.name})` : dish.name,
    note: addons.map(a => a.name).join(', '),
    price: base + extra,
    mrp: dish.mrp || undefined,
    image: dish.image,
    veg: dish.veg,
    source: store.vertical === 'qc' ? 'grocery' : 'food',
    vertical: store.vertical,
    shop: store.name,
    storeId: store.id,
    ...(dish.store99 ? { store99: true } : {}),
  };
};

/** True when tapping ADD needs a choice first (a size or add-ons). */
export const needsChoice = dish => (dish.variants?.length || 0) > 0 || (dish.addonIds?.length || 0) > 0;

/** Bottom sheet to pick a size, add-ons and a quantity for one dish, then put it in the cart. */
export default function CustomizeSheet({ dish, store, visible, onClose }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const { add } = useCart();
  const [variantId, setVariantId] = useState('');
  const [picked, setPicked] = useState({});
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);

  const wantsAddons = !!dish && (dish.addonIds?.length || 0) > 0;
  const addonsReq = useAsync(
    wantsAddons && store ? `addons:${store.vertical}:${store.id}` : null,
    () => getAddons(store.vertical, store.id),
    { enabled: visible && wantsAddons && !!store },
  );
  const options = useMemo(() => (addonsReq.data || []).filter(a => dish?.addonIds.includes(a.id)), [addonsReq.data, dish]);

  useEffect(() => {
    if (visible && dish) {
      setVariantId(dish.variants?.[0]?.id || '');
      setPicked({});
      setQty(Math.max(1, dish.minQty || 1));
      setBusy(false);
    }
  }, [visible, dish]);

  if (!dish || !store) return null;
  const variants = dish.variants || [];
  const variant = variants.find(v => v.id === variantId) || null;
  const addons = options.filter(a => picked[a.id]);
  const unit = toCartItem(dish, store, { variant, addons }).price;
  const min = Math.max(1, dish.minQty || 1);
  const max = dish.maxQty > 0 ? dish.maxQty : 20;

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    const item = toCartItem(dish, store, { variant, addons });
    for (let i = 0; i < qty; i += 1) {
      // the first add may ask "start a new cart?"; if the customer says no, nothing is added
      const ok = await add(item);
      if (!ok) break;
      if (i === qty - 1) haptic('success');
    }
    setBusy(false);
    onClose();
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={dish.name}
      footer={<Btn title={`Add to cart  ·  ${formatINR(unit * qty)}`} onPress={submit} loading={busy} />}
    >
      <View>
        {dish.image ? <NetImage uri={dish.image} style={s.img} /> : null}
        <View style={s.meta}>
          <Text style={[s.caption, { flex: 1 }]} numberOfLines={1}>
            From {store.name}
          </Text>
          <Text style={s.price}>{formatINR(unit)}</Text>
          {dish.mrp ? <Text style={s.mrp}>{formatINR(dish.mrp)}</Text> : null}
        </View>
        {/* grocery: the price per 100 g / 100 ml / piece, to compare pack sizes (only for a product with no sizes to choose) */}
        {!variants.length && unitPrice(unit, dish.unit) ? <Text style={s.unitPrice}>{unitPrice(unit, dish.unit)}</Text> : null}
        {dish.desc ? <Text style={s.desc}>{dish.desc}</Text> : null}

        {variants.length > 0 ? (
          <View style={s.group}>
            <Text style={s.groupTitle} accessibilityRole="header">
              Choose a size
            </Text>
            {variants.map(v => (
              <Press
                key={v.id}
                onPress={() => setVariantId(v.id)}
                accessibilityRole="radio"
                accessibilityState={{ selected: v.id === variantId }}
                accessibilityLabel={`${v.name}, ${formatINR(v.price)}`}
                style={s.opt}
              >
                <View style={[s.radio, v.id === variantId && { borderColor: colors.primary }]}>
                  {v.id === variantId ? <View style={s.radioDot} /> : null}
                </View>
                <Text style={[s.optName, { flex: 1 }]}>{v.name}</Text>
                <Text style={s.optPrice}>{formatINR(v.price)}</Text>
              </Press>
            ))}
          </View>
        ) : null}

        {wantsAddons ? (
          <View style={s.group}>
            <Text style={s.groupTitle} accessibilityRole="header">
              Add-ons
            </Text>
            {addonsReq.loading && !options.length ? (
              <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
            ) : addonsReq.error && !options.length ? (
              <Press onPress={addonsReq.reload} style={s.opt} accessibilityLabel="Add-ons did not load. Tap to retry">
                <Text style={[s.optName, { color: colors.danger }]}>Could not load add-ons. Tap to retry.</Text>
              </Press>
            ) : (
              options.map(a => {
                const on = !!picked[a.id];
                return (
                  <Press
                    key={a.id}
                    onPress={() => setPicked(p => ({ ...p, [a.id]: !p[a.id] }))}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={`${a.name}, plus ${formatINR(a.price)}`}
                    style={s.opt}
                  >
                    <View style={[s.check, on && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
                      {on ? <Check size={14} color={colors.onPrimary} /> : null}
                    </View>
                    <Text style={[s.optName, { flex: 1 }]}>{a.name}</Text>
                    <Text style={s.optPrice}>+{formatINR(a.price)}</Text>
                  </Press>
                );
              })
            )}
          </View>
        ) : null}

        <View style={s.qtyRow}>
          <Text style={s.groupTitle}>Quantity</Text>
          <View style={s.stepper}>
            <Press onPress={() => setQty(n => Math.max(min, n - 1))} disabled={qty <= min} accessibilityLabel="Decrease quantity" style={s.stepBtn}>
              <Minus size={18} color={colors.onPrimary} />
            </Press>
            <Text style={s.qty} accessibilityLiveRegion="polite">
              {qty}
            </Text>
            <Press onPress={() => setQty(n => Math.min(max, n + 1))} disabled={qty >= max} accessibilityLabel="Increase quantity" style={s.stepBtn}>
              <Plus size={18} color={colors.onPrimary} />
            </Press>
          </View>
        </View>
      </View>
    </BottomSheet>
  );
}

const makeStyles = colors => StyleSheet.create({
  img: { width: '100%', aspectRatio: 2, borderRadius: radius.md },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  caption: { fontSize: 12, color: colors.textSecondary },
  price: { fontSize: 16, fontWeight: '600', color: colors.text },
  mrp: { fontSize: 12, color: colors.muted, textDecorationLine: 'line-through' },
  unitPrice: { fontSize: 12, fontWeight: '500', color: colors.textSecondary, marginTop: 2, textAlign: 'right' },
  desc: { fontSize: 14, color: colors.textSecondary, marginTop: 8, lineHeight: 20 },
  group: { marginTop: 16 },
  groupTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  opt: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  optName: { fontSize: 14, color: colors.text },
  optPrice: { fontSize: 14, color: colors.textSecondary, fontWeight: '500' },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  check: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  qtyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 16 },
  stepper: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.green, borderRadius: radius.sm },
  stepBtn: { width: 44, height: 40, alignItems: 'center', justifyContent: 'center' },
  qty: { color: colors.onPrimary, fontWeight: '600', fontSize: 15, minWidth: 28, textAlign: 'center' },
});
