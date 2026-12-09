import React from 'react';
import { Text, View, StyleSheet } from 'react-native';
import Animated, { ZoomIn } from 'react-native-reanimated';
import { Plus, Minus } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import { useCart } from '../navigation/CartContext';
import { useToast } from './Kit';
import { playAdd } from '../utils/cartFly';
import { toCartItem, needsChoice } from './CustomizeSheet';

/**
 * ADD that becomes a - / + stepper for one dish (same look as the old AddButton).
 * A dish with sizes or add-ons opens the choice sheet (`onChoose`) instead of adding straight away; one without goes in directly.
 * `store` is { id, name, vertical }. A closed store or a sold-out dish shows a plain label instead of a button.
 */
export default function DishAdd({ dish, store, onChoose, color: colorProp, closed }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const color = colorProp || colors.green;
  const { add, dec, items } = useCart();
  const toast = useToast();
  // the same dish from the 99 Store and at its normal price are counted apart
  const mine = items.filter(i => i.itemId === dish.id && !!i.store99 === !!dish.store99);
  const qty = mine.reduce((n, i) => n + i.qty, 0);

  if (closed || dish.available === false) return <View style={s.offPill}><Text style={s.off}>{closed ? 'Closed' : 'Unavailable'}</Text></View>;
  if (dish.stockQty !== null && dish.stockQty !== undefined && dish.stockQty <= 0) return <View style={s.offPill}><Text style={s.off}>Out of stock</Text></View>;

  const onAdd = e => {
    if (needsChoice(dish)) {
      onChoose(dish);
      return;
    }
    if (dish.maxQty > 0 && qty >= dish.maxQty) {
      toast.show(`You can order at most ${dish.maxQty} of ${dish.name}`, { tone: 'info' });
      return;
    }
    if (dish.stockQty !== null && dish.stockQty !== undefined && qty >= dish.stockQty) {
      toast.show(`Only ${dish.stockQty} left`, { tone: 'info' });
      return;
    }
    // keep the touch point now; the photo flies only if the item really went in (the customer may refuse to start a new cart)
    const at = e && e.nativeEvent ? { nativeEvent: { pageX: e.nativeEvent.pageX, pageY: e.nativeEvent.pageY } } : null;
    add(toCartItem(dish, store)).then(ok => ok && playAdd(at, { color, image: dish.image }));
  };
  const onRemove = () => {
    // a dish with several sizes or add-on combinations: take one off the line added last
    const line = mine[mine.length - 1];
    if (line) dec(line.id);
  };

  if (qty === 0) {
    return (
      <Press bounce onPress={onAdd} accessibilityLabel={`Add ${dish.name}`} style={[s.addBtn, { borderColor: color }]}>
        <Text style={[s.addText, { color }]}>ADD</Text>
        <Plus size={13} color={color} strokeWidth={3} style={{ marginLeft: 2 }} />
      </Press>
    );
  }
  return (
    <Animated.View entering={ZoomIn.duration(170)} style={[s.stepper, { backgroundColor: color }]}>
      <Press onPress={onRemove} accessibilityLabel={`Remove one ${dish.name}`} style={s.stepBtn}>
        <Minus size={13} color={colors.onPrimary} strokeWidth={3} />
      </Press>
      <Text style={s.qty}>{qty}</Text>
      <Press bounce onPress={onAdd} accessibilityLabel={`Add one more ${dish.name}`} style={s.stepBtn}>
        <Plus size={13} color={colors.onPrimary} strokeWidth={3} />
      </Press>
    </Animated.View>
  );
}

const makeStyles = colors => StyleSheet.create({
  // a solid pill, not bare grey text: this label sits over the dish photo, where plain text could not be read
  offPill: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: 14, minHeight: 32, alignItems: 'center', justifyContent: 'center' },
  off: { fontSize: 12, color: colors.text, fontWeight: '700' },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    paddingHorizontal: 18,
    minHeight: 36,
  },
  addText: { fontSize: 13, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.sm, minHeight: 36 },
  stepBtn: { width: 34, height: 36, alignItems: 'center', justifyContent: 'center' },
  qty: { color: colors.onPrimary, fontWeight: '600', fontSize: 13, minWidth: 22, textAlign: 'center' },
});
