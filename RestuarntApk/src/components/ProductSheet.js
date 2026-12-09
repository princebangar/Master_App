import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from './AppAlert';
import Switch from './MaterialSwitch';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { Plus, Trash2, X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { uploadOutletImage } from '../api/restaurant';
import MultiPhotos, { photosOf, uploadPhotos } from './MultiPhotos';
import { Button, Chip, Field, FieldLabel } from '../screens/auth/ui';
import BulkSlabsEditor from './BulkSlabsEditor';
import { slabsToRows, rowsToSlabs, slabsKey, slabProblem } from '../utils/bulkSlabs';

import { decimalOnly, digitsOnly } from '../utils/inputRules';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';
const money = v => decimalOnly(v, 6, 2);
const whole = v => digitsOnly(v, 6);
const isQty = v => /^\d+$/.test(v) && Number(v) >= 1;
const qtyText = v => (v === undefined || v === null || v === '' || Number(v) < 1 ? '' : String(v));
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
// slabs: this unit's bulk prices as editable rows; slabs0 remembers what the server had, so an untouched list is not sent back.
const blankUnit = () => ({ name: '', price: '', stock: '', low: '', sku: '', stock0: '', low0: '', sku0: '', slabs: [], slabs0: '[]' });
const slabFields = list => { const rows = slabsToRows(list); return { slabs: rows, slabs0: slabsKey(rows) }; };
const numOrNull = v => (v === '' || v === undefined || v === null ? null : Number(v));

const stockOf = (rows, variantId) => rows.find(r => (r.variantId || '') === (variantId || ''));
// stock0 / low0 / sku0 remember what the server had, so only a real change is sent back.
const stockFields = r => {
  const stock = r && r.stockQty !== null && r.stockQty !== undefined ? String(r.stockQty) : '';
  const low = r && r.lowStockThreshold !== null && r.lowStockThreshold !== undefined ? String(r.lowStockThreshold) : '';
  const sku = r?.sku || '';
  return { stock, low, sku, stock0: stock, low0: low, sku0: sku };
};

const EMPTY = { name: '', description: '', brand: '', unitLabel: '', barcode: '', brand0: '', unitLabel0: '', barcode0: '', categoryId: '', images: [], mrp: '', units: [blankUnit()], minQty: '', maxQty: '', available: true, returnable: false, returnDays: '', returnable0: false, returnDays0: '' };

const fromItem = (it, rows) => {
  const sized = !!it.variantsEnabled && (it.variants || []).length > 0;
  const disc = Number(it.discountPercent) || 0;
  const base = {
    ...EMPTY, name: it.name || '', description: it.description || '',
    brand: it.brand || '', unitLabel: it.unitLabel || '', barcode: it.barcode || '', brand0: it.brand || '', unitLabel0: it.unitLabel || '', barcode0: it.barcode || '', categoryId: it.rawCategoryId || '', images: photosOf(it),
    minQty: qtyText(it.minOrderQuantity), maxQty: qtyText(it.maxOrderQuantity), available: it.inStock !== false,
    returnable: it.isReturnable, returnDays: qtyText(it.returnDays), returnable0: it.isReturnable, returnDays0: qtyText(it.returnDays),
  };
  if (sized) return { ...base, units: it.variants.map(v => ({ id: v.id, name: v.name || '', price: String(v.price || ''), ...stockFields(stockOf(rows, v.id)), ...slabFields(v.bulkSlabs) })) };
  const basePrice = Number(it.basePrice) || 0;
  const sell = disc > 0 ? r2(basePrice * (1 - disc / 100)) : basePrice;
  return { ...base, mrp: disc > 0 ? String(basePrice) : '', units: [{ name: '', price: sell ? String(sell) : '', ...stockFields(stockOf(rows, '')), ...slabFields(it.bulkSlabs) }] };
};

/** Bottom sheet: add a product (with its units and stock), or change one. A new product and a change to a live one go to the admin; stock applies at once. */
export default function ProductSheet({ visible, onClose, item, stockRows = [], onSaved }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { categoryList, saveDish, bulkInfo } = useRestaurant();
  const maxDiscount = bulkInfo?.maxDiscountPercent ?? null;
  // The bulk price editor shows when bulk is on for this store, or when the product already has some (so they can be seen and removed).
  const showBulk = u => !!bulkInfo?.enabled || (u.slabs || []).length > 0;
  const editing = !!item;
  const [f, setF] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [upIdx, setUpIdx] = useState(-1); // which photo is uploading while the form sends
  const sendingRef = useRef(false);

  // The categories a product can go in: the admin's and the seller's own that are on.
  const usable = useMemo(() => categoryList.filter(c => c.isActive && (!c.isGlobal ? c.approvalStatus !== 'rejected' : c.approvalStatus === 'approved')), [categoryList]);

  useEffect(() => {
    if (!visible) return;
    setF(item ? fromItem(item, stockRows) : { ...EMPTY, units: [blankUnit()] });
    setErrors({});
  }, [visible, item]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErrors(p => ({ ...p, [k]: undefined })); };
  const setUnit = (i, patch) => { setF(p => ({ ...p, units: p.units.map((u, idx) => (idx === i ? { ...u, ...patch } : u)) })); setErrors(p => ({ ...p, units: undefined, price: undefined, stock: undefined })); };
  const multi = f.units.length > 1;

  const check = () => {
    const e = {};
    if (f.name.trim().length < 2) e.name = 'Enter the product name.';
    if (!f.categoryId) e.categoryId = 'Choose a category.';
    if (!f.images.length) e.images = 'Add at least one photo.';
    if (multi) {
      const names = f.units.map(u => u.name.trim().toLowerCase());
      if (f.units.some(u => !u.name.trim() || !(Number(u.price) > 0))) e.units = 'Every unit needs a name and a price.';
      else if (new Set(names).size !== names.length) e.units = 'Two units have the same name.';
    } else {
      if (!(Number(f.units[0].price) > 0)) e.price = 'Enter the selling price.';
      if (f.mrp !== '' && !(Number(f.mrp) >= Number(f.units[0].price || 0) && Number(f.mrp) > 0)) e.mrp = 'MRP cannot be less than the selling price.';
    }
    if (f.units.some(u => (u.stock !== '' && !/^\d+$/.test(u.stock)) || (u.low !== '' && !/^\d+$/.test(u.low)))) e.stock = 'Stock and low-stock level are whole numbers.';
    const bad = f.units.map(u => slabProblem(u.slabs, u.price, maxDiscount)).find(Boolean);
    if (bad) e.slabs = bad;
    if (f.minQty !== '' && !isQty(f.minQty)) e.minQty = 'Whole number, 1 or more.';
    if (f.maxQty !== '' && !isQty(f.maxQty)) e.maxQty = 'Whole number, 1 or more.';
    if (!e.minQty && !e.maxQty && f.minQty !== '' && f.maxQty !== '' && Number(f.minQty) > Number(f.maxQty)) e.maxQty = 'Maximum must be at least the minimum.';
    if (f.returnable && !(isQty(f.returnDays) && Number(f.returnDays) <= 30)) e.returnDays = 'Enter 1 to 30 days.';
    return e;
  };

  const submit = async () => {
    if (sendingRef.current) return;
    const e = check();
    setErrors(e);
    if (e.images) Alert.alert('Photo needed', 'Add at least one photo of this product.'); // the photo field can be off screen
    if (Object.keys(e).length) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const images = await uploadPhotos(f.images, uploadOutletImage, setUpIdx); // a failed upload stops here, before anything is saved
      const body = { name: f.name.trim(), description: f.description.trim(), categoryId: f.categoryId, image: images[0] || '', images };
      if (multi) {
        body.variantsEnabled = true;
        body.variants = f.units.map(u => ({
          ...(u.id ? { _id: u.id } : {}), name: u.name.trim(), basePrice: Number(u.price),
          ...(u.sku.trim() !== u.sku0 ? { sku: u.sku.trim() } : {}),
          ...(!u.id || u.stock !== u.stock0 ? { stockQty: numOrNull(u.stock) } : {}),
          ...(!u.id || u.low !== u.low0 ? { lowStockThreshold: numOrNull(u.low) } : {}),
          // Bulk prices go only when they changed (or the unit is new): left out, the server keeps what the unit has.
          ...(slabsKey(u.slabs) !== u.slabs0 ? { bulkSlabs: rowsToSlabs(u.slabs) } : {}),
        }));
        if (editing && item.discountPercent) body.discountPercent = 0;
      } else {
        const sell = Number(f.units[0].price);
        const mrp = f.mrp === '' ? 0 : Number(f.mrp);
        body.variantsEnabled = false;
        body.basePrice = mrp > sell ? mrp : sell;
        body.discountPercent = mrp > sell ? r2((1 - sell / mrp) * 100) : 0;
        const u = f.units[0];
        if (!editing || u.sku.trim() !== u.sku0) body.sku = u.sku.trim();
        if (!editing || u.stock !== u.stock0) body.stockQty = numOrNull(u.stock);
        if (!editing || u.low !== u.low0) body.lowStockThreshold = numOrNull(u.low);
        if (slabsKey(u.slabs) !== u.slabs0) body.bulkSlabs = rowsToSlabs(u.slabs);
        if (!editing || f.unitLabel.trim() !== f.unitLabel0) body.unitLabel = f.unitLabel.trim();
      }
      if (!editing || f.brand.trim() !== f.brand0) body.brand = f.brand.trim();
      if (!editing || f.barcode.trim() !== f.barcode0) body.barcode = f.barcode.trim();
      if (f.minQty !== '') body.minOrderQuantity = Number(f.minQty);
      else if (item?.minOrderQuantity) body.minOrderQuantity = '';
      if (f.maxQty !== '') body.maxOrderQuantity = Number(f.maxQty);
      else if (item?.maxOrderQuantity) body.maxOrderQuantity = '';
      if (!editing || f.available !== (item.inStock !== false)) body.isAvailable = f.available;

      if (!editing || f.returnable !== f.returnable0 || (f.returnable && f.returnDays !== f.returnDays0)) {
        body.isReturnable = f.returnable;
        body.returnDays = f.returnable ? Number(f.returnDays) : 0;
      }

      const r = await saveDish(item?.id, body, null);
      if (!r.ok) return; // the context has shown why; the sheet keeps everything typed
      onSaved?.();
      onClose();
    } catch (err) {
      Alert.alert('Could not upload the photo', err?.message || 'Try again.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const live = editing && item.approvalStatus === 'approved';
  const stockFieldsRow = (u, i) => (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <View style={{ flex: 1 }}><Field label="Stock (optional)" placeholder="Not tracked" value={u.stock} onChangeText={t => setUnit(i, { stock: whole(t) })} keyboardType="number-pad" /></View>
      <View style={{ flex: 1 }}><Field label="Low-stock level" placeholder="Optional" value={u.low} onChangeText={t => setUnit(i, { low: whole(t) })} keyboardType="number-pad" /></View>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <Pressable style={s.backdrop} onPress={sending ? undefined : onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <View style={s.grab} />
          <View style={s.titleRow}>
            <AppText style={s.title}>{editing ? 'Edit Product' : 'New Product'}</AppText>
            <TouchableOpacity onPress={onClose} disabled={sending} style={s.close} accessibilityRole="button" accessibilityLabel="Close"><X color={colors.textSecondary} size={18} /></TouchableOpacity>
          </View>
          <AppText style={s.sub}>{live ? 'Customers keep seeing the current product until the admin approves your changes. Stock and the Available switch apply at once; name, price, brand, pack size, barcode, SKU and the return rule wait for review.' : 'The admin approves a product before it shows to customers.'}</AppText>

          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <Field required label="Product name" placeholder="e.g. Aashirvaad Atta" value={f.name} onChangeText={t => set('name', t)} error={errors.name} />

            <FieldLabel label="Category" required />
            {usable.length ? (
              <View style={s.chips}>{usable.map(c => <Chip key={c.id} label={c.name} on={f.categoryId === c.id} onPress={() => set('categoryId', c.id)} />)}</View>
            ) : (
              <AppText style={s.hint}>No category yet. Add one from the Categories tab first.</AppText>
            )}
            {!!errors.categoryId && <AppText style={s.err}>{errors.categoryId}</AppText>}

            <Field label="Brand (optional)" placeholder="e.g. Aashirvaad" value={f.brand} onChangeText={t => set('brand', t.slice(0, 80))} />
            <Field label="Description (optional)" placeholder="Pack details, how to use" value={f.description} onChangeText={t => set('description', t.slice(0, 1000))} multiline numberOfLines={3} style={{ height: 88, textAlignVertical: 'top', paddingTop: 12 }} />
            <MultiPhotos label="Photos *" error={errors.images} value={f.images} onChange={v => set('images', v)} uploading={upIdx} locked={sending} />

            <AppText style={s.label}>{multi ? 'Units' : 'Price and stock'}</AppText>
            {multi ? (
              <View>
                {f.units.map((u, i) => (
                  <View key={u.id || i} style={s.unitBox}>
                    <View style={s.sizeRow}>
                      <View style={{ flex: 1 }}><Field placeholder="Unit, e.g. 500 g" value={u.name} onChangeText={t => setUnit(i, { name: t.slice(0, 60) })} /></View>
                      <View style={{ width: 110 }}><Field placeholder="₹ Price" value={u.price} onChangeText={t => setUnit(i, { price: money(t) })} keyboardType="decimal-pad" /></View>
                      <TouchableOpacity style={s.trash} onPress={() => setF(p => ({ ...p, units: p.units.filter((_, idx) => idx !== i) }))} accessibilityRole="button" accessibilityLabel={`Remove unit ${u.name || i + 1}`}>
                        <Trash2 color={colors.danger} size={18} />
                      </TouchableOpacity>
                    </View>
                    <Field label="SKU (optional)" placeholder="Your code for this unit" value={u.sku} onChangeText={t => setUnit(i, { sku: t.slice(0, 40) })} autoCapitalize="characters" />
                    {stockFieldsRow(u, i)}
                    {showBulk(u) && <BulkSlabsEditor rows={u.slabs} onChange={rows => setUnit(i, { slabs: rows })} unitPrice={u.price} maxDiscount={maxDiscount} disabled={sending} />}
                  </View>
                ))}
                {!!errors.units && <AppText style={s.err}>{errors.units}</AppText>}
              </View>
            ) : (
              <View>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <View style={{ flex: 1 }}><Field required label="Selling price (₹)" placeholder="e.g. 240" value={f.units[0].price} onChangeText={t => setUnit(0, { price: money(t) })} keyboardType="decimal-pad" error={errors.price} /></View>
                  <View style={{ flex: 1 }}><Field label="MRP (optional)" placeholder="e.g. 275" value={f.mrp} onChangeText={t => set('mrp', money(t))} keyboardType="decimal-pad" error={errors.mrp} /></View>
                </View>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <View style={{ flex: 1 }}><Field label="Pack size (optional)" placeholder="e.g. 1 kg" value={f.unitLabel} onChangeText={t => set('unitLabel', t.slice(0, 40))} /></View>
                  <View style={{ flex: 1 }}><Field label="SKU (optional)" placeholder="Your code" value={f.units[0].sku} onChangeText={t => setUnit(0, { sku: t.slice(0, 40) })} autoCapitalize="characters" /></View>
                </View>
                {stockFieldsRow(f.units[0], 0)}
                {showBulk(f.units[0]) && <BulkSlabsEditor rows={f.units[0].slabs} onChange={rows => setUnit(0, { slabs: rows })} unitPrice={f.units[0].price} maxDiscount={maxDiscount} disabled={sending} />}
              </View>
            )}
            {!!errors.stock && <AppText style={s.err}>{errors.stock}</AppText>}
            {!!errors.slabs && <AppText style={s.err}>{errors.slabs}</AppText>}
            {f.units.length < 20 && (
              <TouchableOpacity style={s.addSize} onPress={() => setF(p => ({ ...p, units: [...p.units, blankUnit()] }))} accessibilityRole="button" accessibilityLabel="Add a unit">
                <Plus color={colors.primary} size={16} /><AppText style={s.addSizeText}>{multi ? 'Add another unit' : 'Sold in more than one unit? Add units'}</AppText>
              </TouchableOpacity>
            )}
            {multi && <AppText style={s.hint}>MRP is for single-unit products. Leave stock empty for a unit you do not count.</AppText>}

            <Field label="Barcode (optional)" placeholder="Scan or type" value={f.barcode} onChangeText={t => set('barcode', t.replace(/\D/g, '').slice(0, 14))} keyboardType="number-pad" maxLength={14} />
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}><Field label="Minimum per order" placeholder="No limit" value={f.minQty} onChangeText={t => set('minQty', t.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" error={errors.minQty} /></View>
              <View style={{ flex: 1 }}><Field label="Maximum per order" placeholder="No limit" value={f.maxQty} onChangeText={t => set('maxQty', t.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" error={errors.maxQty} /></View>
            </View>

            <View style={s.switchRow}>
              <View style={{ flex: 1 }}>
                <AppText style={s.switchTitle}>Returnable?</AppText>
                <AppText style={s.hint}>{f.returnable ? 'Customers can ask to return it. You approve each request.' : 'Customers cannot return this product.'}</AppText>
              </View>
              <Switch value={f.returnable} onValueChange={v => set('returnable', v)} trackColor={{ false: colors.cardBorder, true: colors.successLight }} thumbColor={f.returnable ? colors.success : colors.textMuted} accessibilityLabel="Returnable" />
            </View>
            {f.returnable && (
              <Field required label="Return window (days after delivery)" placeholder="e.g. 7" value={f.returnDays} onChangeText={t => set('returnDays', t.replace(/\D/g, '').slice(0, 2))} keyboardType="number-pad" maxLength={2} error={errors.returnDays} />
            )}

            <View style={s.switchRow}>
              <View style={{ flex: 1 }}>
                <AppText style={s.switchTitle}>Available</AppText>
                <AppText style={s.hint}>Turn off to stop customers ordering it for now.</AppText>
              </View>
              <Switch value={f.available} onValueChange={v => set('available', v)} trackColor={{ false: colors.cardBorder, true: colors.successLight }} thumbColor={f.available ? colors.success : colors.textMuted} accessibilityLabel="Available" />
            </View>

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
    wrap: { flex: 1, justifyContent: 'flex-end' },
    sheet: { maxHeight: '92%', backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: 16, paddingTop: 10 },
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
    unitBox: { borderBottomWidth: 1, borderBottomColor: colors.cardBorder, paddingBottom: 6, marginBottom: 6 },
    sizeRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
    trash: { width: 44, height: 47, alignItems: 'center', justifyContent: 'center' },
    addSize: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginTop: 6 },
    addSizeText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  });
