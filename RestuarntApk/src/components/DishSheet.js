import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from './AppAlert';
import Switch from './MaterialSwitch';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { ChevronDown, ChevronUp, Plus, Trash2, X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { uploadOutletImage, fetchStore99 } from '../api/restaurant';
import OutletTargets from './OutletTargets';
import MultiPhotos, { photosOf, uploadPhotos } from './MultiPhotos';
import BrandPicker from './BrandPicker';
import { FormHeader } from './FormKit';
import { Button, Chip, Field, FieldLabel } from '../screens/auth/ui';

import { decimalOnly, digitsOnly } from '../utils/inputRules';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';
const money = v => decimalOnly(v, 6, 2);
const DAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];
const ALL_DAYS = DAYS.map(d => d[1]);
// The parts of the day an item can be served in (key, name, part of the day). Several can be chosen; none means all day. Same keys as the backend.
const MEALS = [['breakfast', 'Breakfast', 'Morning'], ['lunch', 'Lunch', 'Afternoon'], ['snacks', 'Snacks', 'Evening'], ['dinner', 'Dinner', 'Night'], ['late_night', 'Late night', 'After 11 PM']];
// Add or remove one choice; choosing every one is the same as choosing none, so it goes back to "no limit".
const toggleIn = (list, v, all) => { const next = list.includes(v) ? list.filter(x => x !== v) : [...list, v]; return next.length >= all ? [] : next; };
const maskTime = v => {
  const d = String(v ?? '').replace(/\D/g, '').slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`;
};
const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const qtyText = v => (v === undefined || v === null || v === '' || Number(v) < 1 ? '' : String(v));
const badAddonPrice = v => v !== '' && !(Number(v) >= 0);
const isQty = v => /^\d+$/.test(v) && Number(v) >= 1;
const EMPTY = {
  name: '', description: '', foodType: 'Veg', categoryId: '', itemBrandId: '', basePrice: '', discountPercent: '', preparationTime: '', images: [], sizes: [], addonIds: [],
  show99: false, price99: '',
  minQty: '', maxQty: '', schedOn: false, startTime: '09:00', endTime: '22:00', schedDays: ALL_DAYS,
  servedDays: [], servedMeals: [],
};

const schedFromItem = it => {
  const sch = it.availabilitySchedule;
  if (!sch || !sch.isEnabled) return {};
  const rows = Array.isArray(sch.days) ? sch.days : Object.entries(sch.days || {}).map(([day, v]) => ({ day, ...v }));
  const on = rows.filter(r => r.isAvailable !== false);
  const first = on[0] || rows[0] || {};
  return { schedOn: true, startTime: first.startTime || '09:00', endTime: first.endTime || '22:00', schedDays: on.length ? on.map(r => r.day) : ALL_DAYS };
};

const fromItem = it => ({
  ...EMPTY, show99: it.showIn99Store === true, price99: it.showIn99Store === true && Number(it.store99Price) > 0 ? String(it.store99Price) : '',
  minQty: qtyText(it.minOrderQuantity), maxQty: qtyText(it.maxOrderQuantity), ...schedFromItem(it),
  servedDays: it.availableDays || [], servedMeals: it.mealTimes || [],
  name: it.name || '', description: it.description || '', foodType: it.isVeg ? 'Veg' : 'Non-Veg', categoryId: it.rawCategoryId || '', itemBrandId: it.itemBrandId || '',
  basePrice: it.variantsEnabled ? '' : String(it.basePrice || ''), discountPercent: it.discountPercent ? String(it.discountPercent) : '',
  preparationTime: it.preparationTime || '', images: photosOf(it), addonIds: it.addonIds || [],
  sizes: it.variantsEnabled ? (it.variants || []).map(v => ({ id: v.id, name: v.name, price: String(v.price || ''), addons: (v.addons || []).map(a => ({ addonId: a.addonId, price: a.price == null ? '' : String(a.price) })) })) : [],
});

/** Bottom sheet: add an item, or change one. A new item and a change to a live one go to the admin; the live item keeps selling as it is meanwhile. */
export default function DishSheet({ visible, onClose, item, defaultCategoryId = '' }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { categoryList, addons, saveDish } = useRestaurant();
  // Only an add-on that has been approved can be offered with an item.
  const offerable = useMemo(() => addons.filter(a => a.published), [addons]);
  const editing = !!item;
  const [f, setF] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [outletIds, setOutletIds] = useState([]);
  const [sending, setSending] = useState(false);
  const [upIdx, setUpIdx] = useState(-1); // which photo is uploading while the form sends
  const sendingRef = useRef(false);

  // The categories an item can go in: the admin's and the owner's own that are on.
  const usable = useMemo(() => categoryList.filter(c => c.isActive && (!c.isGlobal ? c.approvalStatus !== 'rejected' : c.approvalStatus === 'approved')), [categoryList]);

  useEffect(() => {
    if (!visible) return;
    setF(item ? fromItem(item) : { ...EMPTY, categoryId: defaultCategoryId });
    setErrors({});
    setOutletIds([]);
  }, [visible, item, defaultCategoryId]);

  // The admin's special-price shelf. If it cannot be loaded the section stays hidden.
  const [store, setStore] = useState(null);
  useEffect(() => {
    if (!visible) return undefined;
    let alive = true;
    setStore(null);
    fetchStore99().then(r => { if (alive) setStore(r?.store || null); }).catch(() => {});
    return () => { alive = false; };
  }, [visible]);

  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErrors(p => ({ ...p, [k]: undefined })); };
  const sized = f.sizes.length > 0;
  const storeShown = !!store && item?.isCombo !== true;
  const storeOff = storeShown && !store.active;
  const storeBlocked = storeShown && (storeOff || sized);
  const on99 = storeShown && !storeBlocked && f.show99;
  const normal = sized ? 0 : Number(f.basePrice);
  const err99 = () => {
    const p = Number(f.price99);
    if (f.price99 === '' || !(p > 0)) return 'Enter the special price.';
    if (p > Number(store.maxPrice)) return `Up to ₹${store.maxPrice}.`;
    if (normal > 0 && p > normal) return 'Cannot be more than the normal price.';
    return undefined;
  };
  const setSize = (i, patch) => setF(p => ({ ...p, sizes: p.sizes.map((x, idx) => (idx === i ? { ...x, ...patch } : x)) }));

  const toggleSizeAddon = (i, id) => setF(p => ({
    ...p,
    sizes: p.sizes.map((x, idx) => {
      if (idx !== i) return x;
      const cur = x.addons || [];
      return { ...x, addons: cur.some(a => a.addonId === id) ? cur.filter(a => a.addonId !== id) : [...cur, { addonId: id, price: '' }] };
    }),
  }));
  const setSizeAddonPrice = (i, id, price) => setF(p => ({
    ...p,
    sizes: p.sizes.map((x, idx) => (idx !== i ? x : { ...x, addons: (x.addons || []).map(a => (a.addonId === id ? { ...a, price } : a)) })),
  }));

  const check = () => {
    const e = {};
    if (f.name.trim().length < 2) e.name = 'Enter the item name.';
    if (!f.categoryId) e.categoryId = 'Choose a category.';
    if (!f.images.length) e.images = 'Add at least one photo.';
    if (sized) {
      if (f.sizes.some(x => !x.name.trim() || !(Number(x.price) > 0))) e.sizes = 'Every size needs a name and a price.';
      else if (f.sizes.some(x => (x.addons || []).some(a => badAddonPrice(a.price)))) e.sizes = 'Check the add-on prices for each size.';
    } else if (!(Number(f.basePrice) > 0)) e.basePrice = 'Enter a price.';
    if (f.discountPercent !== '' && !(Number(f.discountPercent) >= 0 && Number(f.discountPercent) <= 100)) e.discountPercent = 'Discount must be between 0 and 100%.';
    if (f.minQty !== '' && !isQty(f.minQty)) e.minQty = 'Whole number, 1 or more.';
    if (f.maxQty !== '' && !isQty(f.maxQty)) e.maxQty = 'Whole number, 1 or more.';
    if (!e.minQty && !e.maxQty && f.minQty !== '' && f.maxQty !== '' && Number(f.minQty) > Number(f.maxQty)) e.maxQty = 'Maximum must be at least the minimum.';
    if (on99) { const m = err99(); if (m) e.price99 = m; }
    if (f.schedOn) {
      if (!validTime(f.startTime)) e.startTime = 'Use HH:mm, e.g. 09:00.';
      if (!validTime(f.endTime)) e.endTime = 'Use HH:mm, e.g. 22:00.';
      if (!e.startTime && !e.endTime && f.startTime === f.endTime) e.endTime = 'Start and end cannot be the same.';
      if (!f.schedDays.length) e.schedDays = 'Choose at least one day.';
    }
    return e;
  };

  const submit = async () => {
    if (sendingRef.current) return;
    const e = check();
    setErrors(e);
    if (e.images) Alert.alert('Photo needed', 'Add at least one photo of this item.'); // the photo field can be off screen
    if (Object.keys(e).length) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const images = await uploadPhotos(f.images, uploadOutletImage, setUpIdx); // a failed upload stops here, before anything is saved
      const body = {
        name: f.name.trim(), description: f.description.trim(), foodType: f.foodType, categoryId: f.categoryId, itemBrandId: f.itemBrandId, image: images[0] || '', images,
        addonIds: f.addonIds, preparationTime: f.preparationTime.trim(), discountPercent: f.discountPercent === '' ? 0 : Number(f.discountPercent),
        ...(sized
          ? { variantsEnabled: true, variants: f.sizes.map(x => ({ ...(x.id ? { _id: x.id } : {}), name: x.name.trim(), basePrice: Number(x.price), addons: (x.addons || []).map(a => ({ addonId: a.addonId, price: a.price === '' ? null : Number(a.price) })) })) }
          : { variantsEnabled: false, basePrice: Number(f.basePrice) }),
      };
      if (on99) { body.showIn99Store = true; body.store99Price = Number(f.price99); }
      else if (item?.showIn99Store === true && storeShown && (!f.show99 || sized)) body.showIn99Store = false;
      body.availableDays = f.servedDays;
      body.mealTimes = f.servedMeals;
      if (f.minQty !== '') body.minOrderQuantity = Number(f.minQty);
      else if (item?.minOrderQuantity) body.minOrderQuantity = '';
      if (f.maxQty !== '') body.maxOrderQuantity = Number(f.maxQty);
      else if (item?.maxOrderQuantity) body.maxOrderQuantity = '';
      if (f.schedOn) {
        body.availabilitySchedule = {
          isEnabled: true,
          days: Object.fromEntries(ALL_DAYS.map(d => [d, f.schedDays.includes(d)
            ? { isAvailable: true, startTime: f.startTime, endTime: f.endTime }
            : { isAvailable: false }])),
        };
      } else if (item?.availabilitySchedule?.isEnabled) {
        body.availabilitySchedule = { isEnabled: false };
      }
      const r = await saveDish(item?.id, body, editing ? null : (outletIds === 'all' || outletIds.length ? outletIds : null));
      if (!r.ok) return;
      const failed = (r.copies || []).filter(c => !c.ok);
      if (failed.length) Alert.alert('Some outlets were skipped', failed.map(c => `${c.name}: ${c.error}`).join('\n'));
      onClose();
    } catch (err) {
      Alert.alert('Could not upload the photo', err?.message || 'Try again.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const live = editing && item.approvalStatus === 'approved';
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <FormHeader title={editing ? 'Edit Item' : 'New Item'} onBack={onClose} disabled={sending} />
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}>
            <AppText style={[s.sub, { marginTop: 12 }]}>{live ? 'Customers keep seeing the current item until the admin approves your changes. Stock on / off applies at once.' : 'The admin approves an item before it shows to customers.'}</AppText>
            <Field required label="Item name" placeholder="e.g. Paneer Butter Masala" value={f.name} onChangeText={t => set('name', t)} error={errors.name} />

            <AppText style={s.label}>Veg or non-veg</AppText>
            <View style={s.chips}>
              <Chip label="Veg" on={f.foodType === 'Veg'} onPress={() => set('foodType', 'Veg')} />
              <Chip label="Non-veg" on={f.foodType === 'Non-Veg'} onPress={() => set('foodType', 'Non-Veg')} />
            </View>

            <FieldLabel label="Category" required />
            {usable.length ? (
              <View style={s.chips}>{usable.map(c => <Chip key={c.id} label={c.name} on={f.categoryId === c.id} onPress={() => set('categoryId', c.id)} />)}</View>
            ) : (
              <AppText style={s.hint}>No category yet. Add one from the Categories tab first.</AppText>
            )}
            {!!errors.categoryId && <AppText style={s.err}>{errors.categoryId}</AppText>}

            {/* the admin's brands (Amul, Coca-Cola ...): optional; '' clears it */}
            <BrandPicker value={f.itemBrandId} onChange={v => set('itemBrandId', v)} currentName={item?.itemBrandName || ''} disabled={sending} />

            <View style={s.switchRow}>
              <View style={{ flex: 1 }}>
                <AppText style={s.switchTitle}>Sold in sizes</AppText>
                <AppText style={s.hint}>Half / Full, Small / Large...</AppText>
              </View>
              <Switch
                value={sized}
                onValueChange={v => setF(p => ({ ...p, sizes: v ? [{ name: '', price: p.basePrice, addons: [] }, { name: '', price: '', addons: [] }] : [] }))}
                trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                thumbColor={sized ? colors.success : colors.textMuted}
                accessibilityLabel="Sold in sizes"
              />
            </View>

            {sized ? (
              <View>
                {f.sizes.map((x, i) => (
                  <View key={x.id || i}>
                  <View style={s.sizeRow}>
                    <View style={{ flex: 1 }}><Field placeholder="Size, e.g. Half" value={x.name} onChangeText={t => setSize(i, { name: t })} /></View>
                    <View style={{ width: 110 }}><Field placeholder="₹ Price" value={x.price} onChangeText={t => setSize(i, { price: money(t) })} keyboardType="decimal-pad" /></View>
                    {f.sizes.length > 1 && (
                      <TouchableOpacity style={s.trash} onPress={() => setF(p => ({ ...p, sizes: p.sizes.filter((_, idx) => idx !== i) }))} accessibilityRole="button" accessibilityLabel="Remove this size">
                        <Trash2 color={colors.danger} size={18} />
                      </TouchableOpacity>
                    )}
                  </View>
                  {offerable.length > 0 && (
                    <View>
                      <TouchableOpacity style={s.addonToggle} onPress={() => setSize(i, { open: !x.open })} accessibilityRole="button" accessibilityState={{ expanded: !!x.open }} accessibilityLabel={`Add-ons for this size, ${(x.addons || []).length} chosen`}>
                        <AppText style={s.addSizeText}>Add-ons ({(x.addons || []).length})</AppText>
                        {x.open ? <ChevronUp color={colors.primary} size={16} /> : <ChevronDown color={colors.primary} size={16} />}
                      </TouchableOpacity>
                      {!!x.open && (
                        <View style={s.addonBox}>
                          <AppText style={s.hint}>Choose which add-ons customers can add to this size.</AppText>
                          <View style={[s.chips, { marginTop: 8 }]}>
                            {offerable.map(a => (
                              <Chip key={a.id} label={`${a.name} ₹${a.published.price}`} on={(x.addons || []).some(r => r.addonId === a.id)} onPress={() => toggleSizeAddon(i, a.id)} />
                            ))}
                          </View>
                          {(x.addons || []).map(r => {
                            const a = offerable.find(o => o.id === r.addonId);
                            if (!a) return null;
                            return (
                              <Field key={r.addonId} label={`${a.name}: price for this size (₹)`} placeholder={String(a.published.price)} value={r.price} onChangeText={t => setSizeAddonPrice(i, r.addonId, money(t))} keyboardType="decimal-pad" error={badAddonPrice(r.price) ? 'Enter a valid price' : undefined} />
                            );
                          })}
                        </View>
                      )}
                    </View>
                  )}
                  </View>
                ))}
                {!!errors.sizes && <AppText style={s.err}>{errors.sizes}</AppText>}
                {f.sizes.length < 10 && (
                  <TouchableOpacity style={s.addSize} onPress={() => setF(p => ({ ...p, sizes: [...p.sizes, { name: '', price: '', addons: [] }] }))} accessibilityRole="button">
                    <Plus color={colors.primary} size={16} /><AppText style={s.addSizeText}>Add a size</AppText>
                  </TouchableOpacity>
                )}
              </View>
            ) : (
              <Field required label="Price (₹)" placeholder="e.g. 180" value={f.basePrice} onChangeText={t => set('basePrice', money(t))} keyboardType="decimal-pad" error={errors.basePrice} />
            )}

            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}><Field label="Discount % (optional)" placeholder="0" value={f.discountPercent} onChangeText={t => set('discountPercent', decimalOnly(t, 3, 2))} keyboardType="decimal-pad" error={errors.discountPercent} /></View>
              <View style={{ flex: 1 }}><Field label="Prep time (optional)" placeholder="15 mins" value={f.preparationTime} onChangeText={t => set('preparationTime', t.slice(0, 40))} /></View>
            </View>

            <Field label="Description (optional)" placeholder="Ingredients, how it is made" value={f.description} onChangeText={t => set('description', t.slice(0, 1000))} multiline numberOfLines={3} style={{ height: 88, textAlignVertical: 'top', paddingTop: 12 }} />
            {offerable.length > 0 && (
              <View>
                <AppText style={s.label}>Add-ons offered with this item</AppText>
                <View style={s.chips}>
                  {offerable.map(a => (
                    <Chip key={a.id} label={`${a.name} ₹${a.published.price}`} on={f.addonIds.includes(a.id)} onPress={() => set('addonIds', f.addonIds.includes(a.id) ? f.addonIds.filter(x => x !== a.id) : [...f.addonIds, a.id])} />
                  ))}
                </View>
              </View>
            )}
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}><Field label="Minimum per order" placeholder="No limit" value={f.minQty} onChangeText={t => set('minQty', t.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" error={errors.minQty} /></View>
              <View style={{ flex: 1 }}><Field label="Maximum per order" placeholder="No limit" value={f.maxQty} onChangeText={t => set('maxQty', t.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" error={errors.maxQty} /></View>
            </View>

            <View>
              <AppText style={s.switchTitle}>When is this item served?</AppText>
              <AppText style={s.hint}>Pick the days and the meal times. Customers see the item only then. Leave "Every day" and "All day" on to serve it always.</AppText>
              <AppText style={s.label}>Days</AppText>
              <View style={s.chips}>
                <Chip label="Every day" on={f.servedDays.length === 0} onPress={() => set('servedDays', [])} />
                {DAYS.map(([short, full]) => <Chip key={full} label={short} on={f.servedDays.includes(full)} onPress={() => set('servedDays', toggleIn(f.servedDays, full, ALL_DAYS.length))} />)}
              </View>
              <AppText style={s.label}>Meal time</AppText>
              <View style={s.chips}>
                <Chip label="All day" on={f.servedMeals.length === 0} onPress={() => set('servedMeals', [])} />
                {MEALS.map(([key, name, part]) => <Chip key={key} label={`${name} · ${part}`} on={f.servedMeals.includes(key)} onPress={() => set('servedMeals', toggleIn(f.servedMeals, key, MEALS.length))} />)}
              </View>
            </View>

            <View style={s.switchRow}>
              <View style={{ flex: 1 }}>
                <AppText style={s.switchTitle}>Serve only at certain times</AppText>
                <AppText style={s.hint}>Hide this item outside these hours. Serving hours apply at once.</AppText>
              </View>
              <Switch
                value={f.schedOn}
                onValueChange={v => set('schedOn', v)}
                trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                thumbColor={f.schedOn ? colors.success : colors.textMuted}
                accessibilityLabel="Serve only at certain times"
              />
            </View>
            {f.schedOn && (
              <View>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <View style={{ flex: 1 }}><Field label="From" placeholder="09:00" value={f.startTime} onChangeText={t => set('startTime', maskTime(t))} keyboardType="number-pad" maxLength={5} error={errors.startTime} /></View>
                  <View style={{ flex: 1 }}><Field label="Until" placeholder="22:00" value={f.endTime} onChangeText={t => set('endTime', maskTime(t))} keyboardType="number-pad" maxLength={5} error={errors.endTime} /></View>
                </View>
                <AppText style={s.label}>On these days</AppText>
                <View style={s.chips}>
                  {DAYS.map(([short, full]) => <Chip key={full} label={short} on={f.schedDays.includes(full)} onPress={() => set('schedDays', f.schedDays.includes(full) ? f.schedDays.filter(x => x !== full) : [...f.schedDays, full])} />)}
                </View>
                {!!errors.schedDays && <AppText style={s.err}>{errors.schedDays}</AppText>}
              </View>
            )}
            {storeShown && (
              <View>
                <View style={s.switchRow}>
                  <View style={{ flex: 1 }}>
                    <AppText style={s.switchTitle}>{store.name}</AppText>
                    <AppText style={s.hint}>
                      {storeOff ? `The ${store.name} is switched off right now` : sized ? `A dish sold by sizes cannot be in the ${store.name}` : `Sell this dish in the ${store.name}`}
                    </AppText>
                  </View>
                  <Switch
                    value={storeBlocked ? false : f.show99}
                    disabled={storeBlocked}
                    onValueChange={v => set('show99', v)}
                    trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                    thumbColor={on99 ? colors.success : colors.textMuted}
                    accessibilityLabel={`Sell this dish in the ${store.name}`}
                  />
                </View>
                {on99 && (
                  <View>
                    <Field label="Special price (₹)" placeholder="e.g. 99" value={f.price99} onChangeText={t => set('price99', money(t))} keyboardType="decimal-pad" error={errors.price99} />
                    <AppText style={s.hint}>Up to ₹{store.maxPrice}, and not more than the normal price{normal > 0 ? ` (₹${normal})` : ''}</AppText>
                    {Number(f.price99) > 0 && normal > 0 && (
                      <View style={s.priceRow}>
                        <AppText style={s.price99}>₹{Number(f.price99)}</AppText>
                        <AppText style={s.priceWas}>₹{normal}</AppText>
                      </View>
                    )}
                  </View>
                )}
              </View>
            )}
            <MultiPhotos label="Photos *" error={errors.images} value={f.images} onChange={v => set('images', v)} uploading={upIdx} locked={sending} />

            {!editing && <OutletTargets value={outletIds} onChange={setOutletIds} active={visible} />}
            {/* The fields with errors are higher up the sheet than this button: say it here too, or a tap on Send looks like it did nothing. */}
            {Object.values(errors).some(Boolean) ? (
              <AppText style={{ color: colors.danger, marginTop: 12, textAlign: 'center' }} accessibilityLiveRegion="polite">
                {`Not sent yet: ${Object.values(errors).find(Boolean)} Check the fields marked in red above.`}
              </AppText>
            ) : null}
            <View style={{ height: 16 }} />
            <Button title={editing ? 'Send changes for approval' : 'Send for approval'} loadingTitle="Sending..." onPress={submit} loading={sending} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      <ToastOverlay />
    </Modal>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
    wrap: { flex: 1 },
    sheet: { flex: 1, backgroundColor: colors.surface },
    grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.cardBorder, marginBottom: 12 },
    titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
    close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -12 },
    sub: { color: colors.textSecondary, fontSize: fs.secondary, marginBottom: 6, lineHeight: lh.secondary },
    label: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 16, marginBottom: 6 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    hint: { color: colors.textMuted, fontSize: fs.label },
    err: { color: colors.danger, fontSize: fs.label, marginTop: 4 },
    switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16 },
    switchTitle: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 6 },
    price99: { color: colors.primary, fontSize: fs.section, fontWeight: fw.semibold },
    priceWas: { color: colors.textMuted, fontSize: fs.secondary, textDecorationLine: 'line-through' },
    sizeRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
    trash: { width: 44, height: 47, alignItems: 'center', justifyContent: 'center' },
    addonToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, alignSelf: 'flex-start' },
    addonBox: { paddingBottom: 8 },
    addSize: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginTop: 6 },
    addSizeText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  });
