import React from 'react';
import { View, Text, TextInput, StyleSheet } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import {
  ArrowLeft,
  ShoppingCart,
  Search,
  Plus,
  Minus,
  Lock,
  Mic,
  X,
} from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import Press from './Pressable';
import { useCart } from '../navigation/CartContext';
import { useAuth } from '../navigation/AuthContext';
export const brandGradient = ['#FF7A1A', '#FF5100'];
export const gold = brandGradient;

/** `service` ('food' | 'taxi' | 'grocery') paints the button in that service's colour with its own text colour (dark on yellow). */
export function PrimaryButton({ title, onPress, disabled, style, textStyle, icon: Icon, service }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const v = useVertical(service || 'food');
  if (service) {
    return (
      <Press onPress={onPress} disabled={disabled} style={[{ opacity: disabled ? 0.5 : 1 }, style]}>
        <View style={[s.goldBtn, { backgroundColor: v.color }]}>
          {Icon ? <Icon size={18} color={v.onColor} style={{ marginRight: 8 }} /> : null}
          <Text style={[s.goldText, { color: v.onColor }, textStyle]}>{title}</Text>
        </View>
      </Press>
    );
  }
  return (
    <Press
      onPress={onPress}
      disabled={disabled}
      style={[{ opacity: disabled ? 0.5 : 1 }, style]}
    >
      <LinearGradient
        colors={colors.primaryGradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={s.goldBtn}
      >
        {Icon ? <Icon size={18} color={colors.onPrimary} style={{ marginRight: 8 }} /> : null}
        <Text style={[s.goldText, textStyle]}>{title}</Text>
      </LinearGradient>
    </Press>
  );
}

export const GoldButton = PrimaryButton;
export function ScreenHeader({ title, cart, right }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const nav = useNavigation();
  const { count } = useCart();
  return (
    <View style={[s.header, { paddingTop: insets.top + 10 }]}>
      <Press onPress={() => nav.goBack()} style={s.iconBtn}>
        <ArrowLeft size={22} color={colors.text} />
      </Press>
      <Text style={s.headerTitle}>{title}</Text>
      {right ? (
        right
      ) : cart ? (
        <Press onPress={() => nav.navigate('Cart')} style={s.iconBtn}>
          <ShoppingCart size={22} color={colors.text} />
          {count > 0 && (
            <View style={s.badge}>
              <Text style={s.badgeText}>{count}</Text>
            </View>
          )}
        </Press>
      ) : (
        <View style={s.iconBtn} />
      )}
    </View>
  );
}
/** `onMic` adds the clear and "search by voice" buttons; without it the box is the plain one. */
export function SearchBox({ placeholder, value, onChangeText, onMic, micColor }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.search}>
      <Search size={18} color={colors.muted} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        style={{
          flex: 1,
          paddingVertical: 0,
          fontSize: 14,
          color: colors.text,
        }}
      />
      {onMic && value ? (
        <Press onPress={() => onChangeText('')} hitSlop={{ top: 13, bottom: 13, left: 8, right: 4 }} accessibilityRole="button" accessibilityLabel="Clear search">
          <X size={18} color={colors.textSecondary} />
        </Press>
      ) : null}
      {onMic ? (
        <Press onPress={onMic} hitSlop={{ top: 13, bottom: 13, left: 4, right: 13 }} accessibilityRole="button" accessibilityLabel="Search by voice">
          <Mic size={18} color={micColor || colors.primary} />
        </Press>
      ) : null}
    </View>
  );
}
/** Modern Blinkit/Zepto-style "ADD" button that turns into an active stepper. */
export function AddButton({ item, color: colorProp }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const color = colorProp || colors.green;
  const { qtyOf, add, dec } = useCart();
  const q = qtyOf(item.id);
  if (q === 0) {
    return (
      <Press
        onPress={() => add(item)}
        style={[s.addBtn, { borderColor: color }]}
      >
        <Text style={[s.addText, { color }]}>ADD</Text>
        <Plus size={13} color={color} strokeWidth={3} style={{ marginLeft: 2 }} />
      </Press>
    );
  }
  return (
    <View style={[s.stepper, { backgroundColor: color }]}>
      <Press onPress={() => dec(item.id)} style={s.stepBtn}>
        <Minus size={13} color={colors.onPrimary} strokeWidth={3} />
      </Press>
      <Text style={s.qty}>{q}</Text>
      <Press onPress={() => add(item)} style={s.stepBtn}>
        <Plus size={13} color={colors.onPrimary} strokeWidth={3} />
      </Press>
    </View>
  );
}
/** Shown on tabs that need an account when browsing as a guest. */
export function GuestPrompt({ title, body }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const { requireAuth } = useAuth();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.bg,
        paddingTop: insets.top + 16,
        paddingHorizontal: 24,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View style={s.lock}>
        <Lock size={30} color={colors.blueBright} />
      </View>
      <Text style={s.promptTitle}>{title}</Text>
      <Text style={s.promptBody}>{body}</Text>
      <GoldButton
        title="Log in / Sign up"
        onPress={() => requireAuth(() => {})}
        style={{ alignSelf: 'stretch', marginTop: 20 }}
      />
    </View>
  );
}
const makeStyles = colors => StyleSheet.create({
  goldBtn: {
    height: 52,
    borderRadius: radius.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    shadowColor: colors.primary,
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  goldText: { color: colors.onPrimary, fontSize: 16, fontWeight: '600' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingBottom: 10,
    backgroundColor: colors.bg,
  },
  iconBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 18, fontWeight: '600', color: colors.text },
  badge: {
    position: 'absolute',
    top: 2,
    right: 0,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: { color: colors.onPrimary, fontSize: 10, fontWeight: '600' },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    height: 46,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.green,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 5,
    backgroundColor: colors.surface,
    minWidth: 64,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  addText: { color: colors.green, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.green,
    borderRadius: 8,
    paddingHorizontal: 2,
    minWidth: 70,
    height: 28,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  stepBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qty: {
    color: colors.onPrimary,
    fontWeight: '700',
    fontSize: 13,
    minWidth: 16,
    textAlign: 'center',
  },
  lock: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.blueBright + '22',
    alignItems: 'center',
    justifyContent: 'center',
  },
  promptTitle: {
    fontSize: 20,
    fontWeight: '600',
    color: colors.text,
    marginTop: 16,
  },
  promptBody: {
    fontSize: 14,
    color: colors.muted,
    textAlign: 'center',
    marginTop: 6,
  },
});
