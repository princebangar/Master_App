import React, { useMemo } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Plus, Trash2 } from 'lucide-react-native';
import AppText from './AppText';
import { Field } from '../screens/auth/ui';
import { useTheme } from '../theme';
import { decimalOnly, digitsOnly } from '../utils/inputRules';
import { blankSlab, percentOff } from '../utils/bulkSlabs';
import { fs, fw } from '../theme/typography';

/**
 * Bulk prices for one unit (or one product sold without units): "from 12 units, each costs 18".
 * The seller types a quantity and a price per unit; the percent off is shown beside each row so a price that is too deep is seen before
 * it is sent. The server checks it again against the admin's limit, so this only helps, it does not decide.
 */
export default function BulkSlabsEditor({ rows, onChange, unitPrice, maxDiscount, error, disabled }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const set = (i, patch) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <View style={s.box}>
      <AppText style={s.title}>Bulk prices</AppText>
      <AppText style={s.hint}>
        Customers who buy this many get this price on each one.{maxDiscount != null ? ` You can go up to ${maxDiscount}% below the normal price.` : ''}
      </AppText>
      {rows.map((r, i) => (
        <View key={i} style={s.row}>
          <View style={{ flex: 1 }}>
            <Field placeholder="From qty, e.g. 12" value={r.qty} onChangeText={t => set(i, { qty: digitsOnly(t, 4) })} keyboardType="number-pad" editable={!disabled} />
          </View>
          <View style={{ flex: 1 }}>
            <Field placeholder="₹ each" value={r.price} onChangeText={t => set(i, { price: decimalOnly(t, 6, 2) })} keyboardType="decimal-pad" editable={!disabled} />
          </View>
          <View style={s.pct}>
            <AppText style={s.pctText}>{percentOff(r.price, unitPrice)}</AppText>
          </View>
          <TouchableOpacity style={s.trash} disabled={disabled} onPress={() => onChange(rows.filter((_, idx) => idx !== i))} accessibilityRole="button" accessibilityLabel={`Remove bulk price ${i + 1}`}>
            <Trash2 color={colors.danger} size={18} />
          </TouchableOpacity>
        </View>
      ))}
      {!!error && <AppText style={s.err}>{error}</AppText>}
      {rows.length < 10 && (
        <TouchableOpacity style={s.add} disabled={disabled} onPress={() => onChange([...rows, blankSlab()])} accessibilityRole="button" accessibilityLabel="Add a bulk price">
          <Plus color={colors.primary} size={16} />
          <AppText style={s.addText}>{rows.length ? 'Add another bulk price' : 'Add a bulk price'}</AppText>
        </TouchableOpacity>
      )}
    </View>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    box: { marginTop: 8 },
    title: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold },
    hint: { color: colors.textMuted, fontSize: fs.label, marginBottom: 4 },
    row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
    pct: { width: 72, height: 47, justifyContent: 'center' },
    pctText: { color: colors.success, fontSize: fs.label, fontWeight: fw.semibold },
    trash: { width: 44, height: 47, alignItems: 'center', justifyContent: 'center' },
    err: { color: colors.danger, fontSize: fs.label, marginTop: 4 },
    add: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
    addText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  });
