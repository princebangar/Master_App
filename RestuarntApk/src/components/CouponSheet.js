import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import Switch from './MaterialSwitch';
import AppText, { AppTextInput } from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { fetchMenuOutlets } from '../api/restaurant';
import { Button, Chip, Field } from '../screens/auth/ui';
import { fs, fw } from '../theme/typography';
import { useVocab } from '../utils/vertical';
import { ToastOverlay } from '../context/ToastContext';

const TYPES = [['percentage', 'Percentage off'], ['flat-price', 'Flat amount off']];
const SCOPES = [['all', 'All customers'], ['first-time', 'First-time only']];
const EXPIRIES = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'No end date']];

const MAX_DISHES = 50;
const WORKS_IN = [['this', 'This outlet only'], ['all', 'All my outlets'], ['choose', 'Choose outlets']];

const toNum = v => (String(v).trim() === '' ? null : Number(v));
const isWhole = n => Number.isFinite(n) && n > 0 && Math.floor(n) === n;

/** Bottom sheet: create a coupon on the server. Stays open with the typed values if the server refuses. */
export default function CouponSheet({ visible, onClose }) {
  // a grocery store sells products, not dishes
  const { isQc } = useVocab();
  const dish = isQc ? 'product' : 'dish';
  const dishes = isQc ? 'products' : 'dishes';
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { addCoupon, menuItems } = useRestaurant();
  const [code, setCode] = useState('');
  const [type, setType] = useState('percentage');
  const [value, setValue] = useState('');
  const [scope, setScope] = useState('all');
  const [minOrder, setMinOrder] = useState('');
  const [maxDiscount, setMaxDiscount] = useState('');
  const [usageLimit, setUsageLimit] = useState('');
  const [perUser, setPerUser] = useState('');
  const [days, setDays] = useState(30);
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [outlets, setOutlets] = useState([]);
  const [worksIn, setWorksIn] = useState('this');
  const [pickedOutlets, setPickedOutlets] = useState([]);
  const [dishesOn, setDishesOn] = useState(false);
  const [dishIds, setDishIds] = useState([]);
  const [dishQuery, setDishQuery] = useState('');

  useEffect(() => {
    if (!visible) return;
    setCode(''); setType('percentage'); setValue(''); setScope('all'); setMinOrder('');
    setMaxDiscount(''); setUsageLimit(''); setPerUser(''); setDays(30); setErrors({});
    setWorksIn('this'); setPickedOutlets([]); setDishesOn(false); setDishIds([]); setDishQuery('');
    let live = true;
    fetchMenuOutlets().then(d => { if (live) setOutlets(d?.outlets || []); }).catch(() => { if (live) setOutlets([]); });
    return () => { live = false; };
  }, [visible]);

  const clear = k => setErrors(e => (e[k] ? { ...e, [k]: undefined } : e));

  const dishList = useMemo(() => {
    const q = dishQuery.trim().toLowerCase();
    return (menuItems || []).filter(i => !q || String(i.name || '').toLowerCase().includes(q));
  }, [menuItems, dishQuery]);
  const toggleDish = id => {
    setDishIds(p => (p.includes(id) ? p.filter(x => x !== id) : p.length >= MAX_DISHES ? p : [...p, id]));
    clear('dishes');
  };
  const dishesChosen = dishesOn && dishIds.length > 0;

  const validate = () => {
    const e = {};
    const c = code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,20}$/.test(c)) e.code = 'Use 3-20 letters, digits, _ or -.';
    const v = toNum(value);
    if (v === null || !Number.isFinite(v) || v <= 0) e.value = 'Enter a discount above 0.';
    else if (type === 'percentage' && v > 100) e.value = 'Discount cannot exceed 100%.';
    const min = toNum(minOrder);
    if (min !== null && (!Number.isFinite(min) || min < 0)) e.minOrder = 'Enter 0 or more.';
    else if (type === 'flat-price' && !e.value && min !== null && min > 0 && v > min) e.value = 'Discount cannot be more than the minimum order.';
    const max = toNum(maxDiscount);
    if (type === 'percentage' && max !== null && (!Number.isFinite(max) || max <= 0)) e.maxDiscount = 'Enter an amount above 0.';
    const lim = toNum(usageLimit);
    if (lim !== null && !isWhole(lim)) e.usageLimit = 'Enter a whole number above 0.';
    const pu = toNum(perUser);
    if (pu !== null && !isWhole(pu)) e.perUser = 'Enter a whole number above 0.';
    if (dishesOn && dishIds.length === 0) e.dishes = `Choose at least one ${dish}.`;
    if (!dishesChosen && worksIn === 'choose' && pickedOutlets.length === 0) e.outlets = 'Choose at least one outlet.';
    return { e, c, v, min, max, lim, pu };
  };

  const submit = async () => {
    if (sendingRef.current) return;
    const { e, c, v, min, max, lim, pu } = validate();
    setErrors(e);
    if (Object.values(e).some(Boolean)) return;
    sendingRef.current = true;
    setSending(true);
    const body = {
      couponCode: c,
      discountType: type,
      discountValue: v,
      customerScope: scope,
      minOrderValue: min === null ? 0 : min,
    };
    if (type === 'percentage' && max !== null) body.maxDiscount = max;
    if (lim !== null) body.usageLimit = lim;
    if (pu !== null) body.perUserLimit = pu;
    if (dishesOn && dishIds.length) body.itemIds = dishIds;
    else if (worksIn === 'all') body.outletIds = 'all';
    else if (worksIn === 'choose' && pickedOutlets.length) body.outletIds = pickedOutlets;
    if (days > 0) body.endDate = new Date(Date.now() + days * 86400000).toISOString();
    let ok = false;
    try { ok = await addCoupon(body); } catch (err) { ok = false; }
    sendingRef.current = false;
    setSending(false);
    if (ok) onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <Pressable style={s.backdrop} onPress={sending ? undefined : onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <View style={s.grab} />
          <View style={s.titleRow}>
            <AppText style={s.title}>New Coupon</AppText>
            <TouchableOpacity onPress={onClose} disabled={sending} style={s.close} accessibilityRole="button" accessibilityLabel="Close">
              <X color={colors.textSecondary} size={18} />
            </TouchableOpacity>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <Field required label="Coupon code" placeholder="e.g. SPICE50" autoCapitalize="characters" autoCorrect={false} maxLength={20} value={code} onChangeText={t => { setCode(t.toUpperCase()); clear('code'); }} error={errors.code} />
            <AppText style={s.label}>Discount type</AppText>
            <View style={s.chips}>{TYPES.map(([k, l]) => <Chip key={k} label={l} on={type === k} onPress={() => { setType(k); clear('value'); }} />)}</View>
            <Field required label={type === 'percentage' ? 'Discount (%)' : 'Discount (Rs)'} placeholder={type === 'percentage' ? 'e.g. 20' : 'e.g. 100'} kind="decimal" maxLength={type === 'percentage' ? 6 : 9} value={value} onChangeText={t => { setValue(t); clear('value'); }} error={errors.value} />
            <Field label="Minimum order (Rs, optional)" placeholder="e.g. 299" kind="decimal" value={minOrder} onChangeText={t => { setMinOrder(t); clear('minOrder'); clear('value'); }} error={errors.minOrder} />
            {dishesChosen && <AppText style={s.hint}>{`The minimum order is counted on the chosen ${dishes} only, and only those ${dishes} get the discount.`}</AppText>}
            {type === 'percentage' && (
              <Field label="Maximum discount (Rs, optional)" placeholder="e.g. 150" kind="decimal" value={maxDiscount} onChangeText={t => { setMaxDiscount(t); clear('maxDiscount'); }} error={errors.maxDiscount} />
            )}
            <AppText style={s.label}>Who can use it</AppText>
            <View style={s.chips}>{SCOPES.map(([k, l]) => <Chip key={k} label={l} on={scope === k} onPress={() => setScope(k)} />)}</View>
            <Field label="Total uses allowed (optional)" placeholder="e.g. 100" kind="int" maxLength={6} value={usageLimit} onChangeText={t => { setUsageLimit(t); clear('usageLimit'); }} error={errors.usageLimit} />
            <Field label="Uses per customer (optional)" placeholder="e.g. 1" kind="int" maxLength={3} value={perUser} onChangeText={t => { setPerUser(t); clear('perUser'); }} error={errors.perUser} />
            {outlets.length > 0 && (
              <View>
                <AppText style={s.label}>Works in</AppText>
                {dishesChosen ? (
                  <AppText style={s.hint}>{`A coupon for particular ${dishes} works in this ${isQc ? 'store' : 'outlet'} only.`}</AppText>
                ) : (
                  <View>
                    <View style={s.chips}>{WORKS_IN.map(([k, l]) => <Chip key={k} label={l} on={worksIn === k} onPress={() => { setWorksIn(k); clear('outlets'); }} />)}</View>
                    {worksIn === 'choose' && (
                      <View style={[s.chips, { marginTop: 8 }]}>
                        {outlets.map(o => <Chip key={o.id} label={o.outletName || o.name} on={pickedOutlets.includes(o.id)} onPress={() => { setPickedOutlets(p => (p.includes(o.id) ? p.filter(x => x !== o.id) : [...p, o.id])); clear('outlets'); }} />)}
                      </View>
                    )}
                    {!!errors.outlets && <AppText style={s.err}>{errors.outlets}</AppText>}
                    <AppText style={s.hint}>This outlet is always included.</AppText>
                  </View>
                )}
              </View>
            )}
            <View style={s.switchRow}>
              <AppText style={s.switchTitle}>{`Only for particular ${dishes}`}</AppText>
              <Switch
                value={dishesOn}
                onValueChange={v => { setDishesOn(v); clear('dishes'); }}
                trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                thumbColor={dishesOn ? colors.success : colors.textMuted}
                accessibilityLabel={`Only for particular ${dishes}`}
              />
            </View>
            {dishesOn && (
              <View>
                <AppTextInput style={s.search} placeholder={`Search ${dishes}`} placeholderTextColor={colors.textMuted} value={dishQuery} onChangeText={setDishQuery} autoCorrect={false} accessibilityLabel={`Search ${dishes}`} />
                <AppText style={s.hint}>{dishIds.length} {dishIds.length === 1 ? dish : dishes} chosen (up to {MAX_DISHES})</AppText>
                <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={s.dishBox}>
                  {dishList.length === 0 && <AppText style={[s.hint, { padding: 12 }]}>{`No ${dishes} found.`}</AppText>}
                  {dishList.map(i => {
                    const on = dishIds.includes(i.id);
                    return (
                      <TouchableOpacity key={i.id} style={[s.dishRow, on && s.dishRowOn]} onPress={() => toggleDish(i.id)} activeOpacity={0.8} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={`${i.name}, Rs ${i.price}`}>
                        <View style={{ flex: 1 }}>
                          <AppText style={[s.dishName, on && { color: colors.primary }]} numberOfLines={1}>{i.name}</AppText>
                          {!!i.categoryName && <AppText style={s.hint} numberOfLines={1}>{i.categoryName}</AppText>}
                        </View>
                        <AppText style={s.dishPrice}>₹{i.price}</AppText>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
                {!!errors.dishes && <AppText style={s.err}>{errors.dishes}</AppText>}
              </View>
            )}
            <AppText style={s.label}>Valid for</AppText>
            <View style={s.chips}>{EXPIRIES.map(([k, l]) => <Chip key={k} label={l} on={days === k} onPress={() => setDays(k)} />)}</View>
            <View style={{ height: 8 }} />
            <Button title="Create coupon" loadingTitle="Sending..." onPress={submit} loading={sending} disabled={sending} />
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
    hint: { color: colors.textMuted, fontSize: fs.label, marginTop: 6 },
    err: { color: colors.danger, fontSize: fs.label, marginTop: 4 },
    switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, marginTop: 16 },
    switchTitle: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, flex: 1 },
    search: { minHeight: 44, borderWidth: 1, borderColor: colors.cardBorder, borderRadius: radius.sm, paddingHorizontal: 12, color: colors.text, backgroundColor: colors.cardBg },
    dishBox: { maxHeight: 220, marginTop: 8, borderWidth: 1, borderColor: colors.cardBorder, borderRadius: radius.sm },
    dishRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, paddingHorizontal: 12, borderBottomWidth: 1, borderBottomColor: colors.cardBorder },
    dishRowOn: { backgroundColor: colors.primaryLight },
    dishName: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
    dishPrice: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  });
