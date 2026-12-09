import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from './AppAlert';
import Switch from './MaterialSwitch';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { Minus, Plus, X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { useToast, ToastOverlay } from '../context/ToastContext';
import { Button, Chip, Field } from '../screens/auth/ui';
import PhotoPick from './PhotoPick';
import OutletTargets from './OutletTargets';
import { pickPhoto } from '../utils/pickPhoto';
import { imageUri } from '../utils/imageUri';
import { fetchMenuOutlets, saveComboApi, uploadOutletImage } from '../api/restaurant';
import { fs, lh, fw } from '../theme/typography';

const MAX_DISHES = 10;
const MAX_SHOWN = 8;
const money = n => `₹${Math.round(Number(n) * 100) / 100}`;
const pad = n => String(n).padStart(2, '0');

/** DD/MM/YYYY -> Date at the given time (local), or null when it is not a real date. */
const parseDate = (text, end) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(text).trim());
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = end ? new Date(y, mo - 1, d, 23, 59, 0, 0) : new Date(y, mo - 1, d, 0, 0, 0, 0);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? date : null;
};
const fmtDate = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

/** Bottom sheet: add a combo, or change one. Either way it goes to the admin before customers see it. */
export default function ComboSheet({ visible, onClose, combo, onSaved }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { menuItems } = useRestaurant();
  const { showToast } = useToast();
  const editing = !!combo;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState(null); // { uri, ... } for a new photo, or the existing link string
  const [rows, setRows] = useState([]); // [{ itemId, variantId, quantity }]
  const [search, setSearch] = useState('');
  const [price, setPrice] = useState('');
  const [startText, setStartText] = useState('');
  const [endText, setEndText] = useState('');
  const [qty, setQty] = useState('');
  const [active, setActive] = useState(true);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [targets, setTargets] = useState([]); // [] | 'all' | outlet ids (create only)
  const [hasOtherOutlets, setHasOtherOutlets] = useState(false);
  const liveEdit = editing && combo?.approvalStatus === 'approved';

  useEffect(() => {
    if (!visible || editing) return undefined;
    let live = true;
    fetchMenuOutlets().then(d => { if (live) setHasOtherOutlets((d?.outlets || []).length > 0); }).catch(() => { if (live) setHasOtherOutlets(false); });
    return () => { live = false; };
  }, [visible, editing]);

  useEffect(() => {
    if (!visible) return;
    setName(combo?.name || '');
    setDescription(combo?.description || '');
    setPhoto(combo?.image || null);
    setRows((combo?.comboComponents || []).map(c => ({ itemId: String(c.itemId), variantId: c.variantId ? String(c.variantId) : null, quantity: Number(c.quantity) || 1 })));
    setSearch('');
    setPrice(combo ? String(combo.price ?? '') : '');
    setStartText(fmtDate(combo?.comboStartDate));
    setEndText(fmtDate(combo?.comboEndDate));
    setQty(combo?.comboStock == null ? '' : String(combo.comboStockTotal ?? combo.comboStock));
    setActive(combo ? combo.isActive !== false : true);
    setTargets([]);
    setErrors({});
    setFormError('');
  }, [visible, combo]);

  const dishes = useMemo(() => (menuItems || []).filter(i => !i.isCombo && i.approvalStatus === 'approved'), [menuItems]);
  const byId = useMemo(() => {
    const m = {};
    (menuItems || []).forEach(i => { m[String(i.id)] = i; });
    return m;
  }, [menuItems]);

  const setErr = (k, v) => setErrors(e => ({ ...e, [k]: v }));

  /** One chosen row, resolved to a label and a unit price (the chosen size's price for a sized dish). */
  const describe = r => {
    const item = byId[r.itemId];
    const snap = (combo?.comboComponents || []).find(c => String(c.itemId) === r.itemId && String(c.variantId || '') === String(r.variantId || ''));
    if (!item) return { name: snap?.nameSnapshot || 'Dish', unit: Number(snap?.listUnitPrice) || 0, variants: [] };
    const variants = item.variantsEnabled ? item.variants || [] : [];
    const v = variants.find(x => String(x.id) === String(r.variantId));
    // A combo is priced against what the customer pays for the parts (the selling price), which is what the server checks.
    return { name: item.name, unit: Number(v ? v.sellPrice ?? v.price : item.sellPrice ?? item.price) || 0, variants, item };
  };

  const original = rows.reduce((sum, r) => sum + describe(r).unit * r.quantity, 0);
  const priceNum = Number(price);
  const priceOk = price.trim() !== '' && Number.isFinite(priceNum) && priceNum > 0 && priceNum < original;
  const saveAmt = original - priceNum;

  const toggleDish = item => {
    if (!item.inStock) return;
    const id = String(item.id);
    setErr('rows', '');
    setRows(prev => {
      if (prev.some(r => r.itemId === id)) return prev.filter(r => r.itemId !== id);
      if (prev.length >= MAX_DISHES) { setErr('rows', `A combo can hold up to ${MAX_DISHES} dishes`); return prev; }
      const first = item.variantsEnabled && item.variants?.length ? String(item.variants[0].id) : null;
      return [...prev, { itemId: id, variantId: first, quantity: 1 }];
    });
  };
  const patchRow = (id, patch) => setRows(prev => prev.map(r => (r.itemId === id ? { ...r, ...patch } : r)));

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? dishes.filter(d => `${d.name} ${d.categoryName || ''}`.toLowerCase().includes(q)) : dishes;
    return list;
  }, [dishes, search]);
  const shown = filtered.slice(0, MAX_SHOWN);

  const submit = async () => {
    if (sendingRef.current) return;
    const e = {};
    if (name.trim().length < 2 || name.trim().length > 120) e.name = 'Enter a name of 2 to 120 letters.';
    if (rows.length < 2) e.rows = 'Pick at least 2 different dishes.';
    if (!photo) e.photo = 'Add a photo of the combo.';
    if (price.trim() === '' || !Number.isFinite(priceNum) || priceNum <= 0) e.price = 'Enter the combo price.';
    else if (rows.length >= 2 && priceNum >= original) e.price = `The combo price must be less than ${money(original)}`;
    let start = null;
    let end = null;
    if (startText.trim()) { start = parseDate(startText, false); if (!start) e.start = 'Use a real date like 25/12/2026.'; }
    if (endText.trim()) {
      end = parseDate(endText, true);
      if (!end) e.end = 'Use a real date like 31/12/2026.';
      else if (end.getTime() <= Date.now()) e.end = 'The end date must be in the future.';
      else if (start && end <= start) e.end = 'The end date must be after the start date.';
    }
    let available = null;
    if (qty.trim() !== '') {
      const q = Number(qty);
      if (!Number.isInteger(q) || q < 0) e.qty = 'Enter a whole number, or leave empty for no limit.';
      else available = q;
    }
    setErrors(e);
    setFormError('');
    if (Object.keys(e).length) return;

    sendingRef.current = true;
    setSending(true);
    try {
      let image = typeof photo === 'string' ? photo : '';
      if (photo && typeof photo !== 'string') image = await uploadOutletImage(photo); // a failed upload stops the save
      const body = {
        name: name.trim(),
        description: description.trim(),
        image,
        comboPrice: priceNum,
        components: rows.map(r => ({ itemId: r.itemId, ...(r.variantId ? { variantId: r.variantId } : {}), quantity: r.quantity })),
        startDate: start ? start.toISOString() : null,
        endDate: end ? end.toISOString() : null,
        availableQuantity: available,
        isActive: active,
      };
      if (!editing && (targets === 'all' || (Array.isArray(targets) && targets.length))) body.outletIds = targets;
      const res = await saveComboApi(combo?.id || null, body);
      showToast({ type: 'success', title: editing ? 'Changes sent' : 'Combo sent', message: 'The admin will check it before customers see it.' });
      const skipped = (res?.copies || res?.data?.copies || []).filter(c => c && c.ok === false);
      if (onSaved) onSaved();
      onClose();
      if (skipped.length) {
        Alert.alert('Some outlets were skipped', skipped.map(c => `${c.name || 'Outlet'}: ${c.error || 'Could not create the combo'}`).join('\n'));
      }
    } catch (err) {
      setFormError(err?.message || 'Could not save the combo. Try again.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const stepBtn = (label, Icon, onPress, disabled) => (
    <TouchableOpacity style={[s.step, disabled && { opacity: 0.4 }]} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label}>
      <Icon color={colors.text} size={16} />
    </TouchableOpacity>
  );

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <Pressable style={s.backdrop} onPress={sending ? undefined : onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <View style={s.grab} />
          <View style={s.titleRow}>
            <AppText style={s.title}>{editing ? 'Edit Combo' : 'New Combo'}</AppText>
            <TouchableOpacity onPress={onClose} disabled={sending} style={s.close} accessibilityRole="button" accessibilityLabel="Close"><X color={colors.textSecondary} size={18} /></TouchableOpacity>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <Field required label="Combo name" placeholder="e.g. Dal + Naan" value={name} onChangeText={t => { setName(t); setErr('name', ''); }} error={errors.name} maxLength={120} />
            <PhotoPick
              required
              label="Photo"
              error={errors.photo}
              value={photo ? { uri: typeof photo === 'string' ? imageUri(photo) : photo.uri } : null}
              onPick={async src => { const a = await pickPhoto(src); if (a?.uri) { setPhoto(a); setErr('photo', ''); } }}
            />
            <Field label="Description (optional)" placeholder="What is in it" value={description} onChangeText={setDescription} multiline />

            <AppText style={s.label}>Dishes in this combo ({rows.length} of {MAX_DISHES})</AppText>
            {rows.map(r => {
              const d = describe(r);
              return (
                <View key={r.itemId} style={s.pickedRow}>
                  <View style={s.pickedTop}>
                    <View style={{ flex: 1 }}>
                      <AppText style={s.dishName} numberOfLines={2}>{d.name}</AppText>
                      <AppText style={s.dishPrice}>{money(d.unit)} each</AppText>
                    </View>
                    {stepBtn(`Fewer ${d.name}`, Minus, () => patchRow(r.itemId, { quantity: r.quantity - 1 }), r.quantity <= 1)}
                    <AppText style={s.qtyText}>{r.quantity}</AppText>
                    {stepBtn(`More ${d.name}`, Plus, () => patchRow(r.itemId, { quantity: r.quantity + 1 }), r.quantity >= 20)}
                    <TouchableOpacity style={s.step} onPress={() => toggleDish({ id: r.itemId, inStock: true })} accessibilityRole="button" accessibilityLabel={`Remove ${d.name}`}>
                      <X color={colors.danger} size={16} />
                    </TouchableOpacity>
                  </View>
                  {d.variants.length > 0 && (
                    <View style={s.chips}>
                      {d.variants.map(v => <Chip key={String(v.id)} label={`${v.name} ${money(v.sellPrice ?? v.price)}`} on={String(v.id) === String(r.variantId)} onPress={() => patchRow(r.itemId, { variantId: String(v.id) })} />)}
                    </View>
                  )}
                </View>
              );
            })}
            {!!errors.rows && <AppText style={s.err}>{errors.rows}</AppText>}

            <Field placeholder="Search your dishes" value={search} onChangeText={setSearch} />
            {shown.map(d => {
              const on = rows.some(r => r.itemId === String(d.id));
              return (
                <TouchableOpacity
                  key={String(d.id)}
                  style={[s.dishRow, !d.inStock && { opacity: 0.5 }, on && s.dishRowOn]}
                  onPress={() => toggleDish(d)}
                  disabled={!d.inStock}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on, disabled: !d.inStock }}
                  accessibilityLabel={`${d.name}${d.inStock ? '' : ', out of stock'}`}
                >
                  <View style={{ flex: 1 }}>
                    <AppText style={s.dishName} numberOfLines={1}>{d.name}</AppText>
                    <AppText style={s.dishPrice}>{d.inStock ? `${money(d.sellPrice ?? d.price)}${d.categoryName ? ` - ${d.categoryName}` : ''}` : 'Out of stock'}</AppText>
                  </View>
                  <AppText style={[s.pickTag, on && { color: colors.primary }]}>{on ? 'Added' : 'Add'}</AppText>
                </TouchableOpacity>
              );
            })}
            {filtered.length > shown.length && <AppText style={s.hint}>{filtered.length - shown.length} more. Type in the search box to find them.</AppText>}
            {!filtered.length && <AppText style={s.hint}>{dishes.length ? 'No dish matches your search.' : 'No approved dishes yet. Add and get dishes approved first.'}</AppText>}

            <AppText style={s.label}>Original total</AppText>
            <View style={s.readOnly}><AppText style={s.readOnlyText}>{money(original)}</AppText></View>

            <Field required label="Combo price (₹)" placeholder="e.g. 150" kind="decimal" value={price} onChangeText={t => { setPrice(t); setErr('price', ''); }} error={errors.price} />
            {priceOk && <AppText style={s.save}>Customers save {money(saveAmt)} ({Math.round((saveAmt / original) * 100)}%)</AppText>}
            {!priceOk && price.trim() !== '' && rows.length >= 2 && !errors.price && <AppText style={s.err}>The combo price must be above 0 and less than {money(original)}</AppText>}

            <Field label="Start date (optional)" placeholder="DD/MM/YYYY" keyboardType="numbers-and-punctuation" value={startText} onChangeText={t => { setStartText(t); setErr('start', ''); }} error={errors.start} maxLength={10} />
            <Field label="End date (optional)" placeholder="DD/MM/YYYY" keyboardType="numbers-and-punctuation" value={endText} onChangeText={t => { setEndText(t); setErr('end', ''); }} error={errors.end} maxLength={10} />
            <Field label="Available quantity (optional)" placeholder="Empty means no limit" kind="int" maxLength={6} value={qty} onChangeText={t => { setQty(t); setErr('qty', ''); }} error={errors.qty} />

            <View style={s.switchRow}>
              <View style={{ flex: 1 }}>
                <AppText style={s.dishName}>Status</AppText>
                <AppText style={s.dishPrice}>{active ? 'Active' : 'Inactive'}</AppText>
              </View>
              <Switch value={active} onValueChange={setActive} trackColor={{ false: colors.cardBorder, true: colors.successLight }} thumbColor={active ? colors.success : colors.textMuted} accessibilityLabel={`Combo ${active ? 'active' : 'inactive'}`} />
            </View>

            {!editing && (
              <>
                <OutletTargets value={targets} onChange={setTargets} active={visible} />
                {hasOtherOutlets && <AppText style={s.hint}>Each outlet gets its own copy, built from its own dishes with the same names, and the admin approves each one.</AppText>}
              </>
            )}

            {!!formError && <AppText style={[s.err, { marginTop: 12 }]}>{formError}</AppText>}
            <View style={{ height: 14 }} />
            <Button title={editing ? 'Send changes for approval' : 'Send for approval'} loadingTitle="Sending..." onPress={submit} loading={sending} disabled={sending} />
            <AppText style={s.note}>{liveEdit ? 'Customers keep seeing the current combo until the admin approves your changes. Stock, dates and on/off apply at once.' : 'A new or changed combo is checked by the admin before customers see it.'}</AppText>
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
    label: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 16, marginBottom: 6 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
    pickedRow: { borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.primaryLight, borderRadius: radius.md, padding: 10, marginBottom: 8 },
    pickedTop: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    step: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    qtyText: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, minWidth: 22, textAlign: 'center' },
    dishRow: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 10, paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 6 },
    dishRowOn: { borderColor: colors.primary },
    dishName: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    dishPrice: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 1 },
    pickTag: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold },
    hint: { color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary, marginBottom: 4 },
    readOnly: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: radius.md, backgroundColor: colors.surfaceLight, borderWidth: 1, borderColor: colors.cardBorder },
    readOnlyText: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
    save: { color: colors.success, fontSize: fs.body, fontWeight: fw.semibold, marginTop: 6 },
    err: { color: colors.danger, fontSize: fs.secondary, marginTop: 6 },
    switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, marginTop: 14 },
    note: { color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary, textAlign: 'center', marginTop: 10 },
  });
