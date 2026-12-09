import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AlertCircle } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import { useCart } from '../navigation/CartContext';

/**
 * Says why the cart cannot be ordered right now (an item went out of its serving window or out of stock, the restaurant closed...),
 * and when the server names the item, offers to take it out of the cart. `quote` is the result of useQuote.
 */
export default function UnavailableNotice({ quote }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { items, remove } = useCart();
  if (!quote.error) return null;
  const info = quote.errorInfo || {};
  const lines = info.code === 'ITEM_UNAVAILABLE' ? items.filter(i => String(i.itemId) === String(info.details?.itemId)) : [];
  return (
    <View style={s.box} accessibilityLiveRegion="polite">
      <AlertCircle size={18} color={colors.danger} />
      <View style={{ flex: 1 }}>
        <Text style={s.text}>{quote.error}</Text>
        {lines.length ? (
          <Press style={s.btn} onPress={() => lines.forEach(l => remove(l.id))} accessibilityRole="button">
            <Text style={s.btnText} numberOfLines={1}>Remove {lines[0].name} from cart</Text>
          </Press>
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    box: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', backgroundColor: colors.dangerLight, borderRadius: radius.md, padding: 12, marginTop: 10 },
    text: { color: colors.danger, fontSize: 13, lineHeight: 18, fontWeight: '500' },
    btn: { alignSelf: 'flex-start', marginTop: 8, minHeight: 36, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
    btnText: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  });
