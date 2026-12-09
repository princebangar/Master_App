import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import {
  Wallet,
  Smartphone,
  CreditCard,
  Banknote,
  Check,
  Circle,
} from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import { useWallet } from '../navigation/WalletContext';
import { useWalletEnabled } from '../navigation/AppConfigContext';
export const PAYMENTS = {
  wallet: { label: 'Aodo Wallet', Icon: Wallet },
  upi: { label: 'UPI', sub: 'GPay, PhonePe, Paytm', Icon: Smartphone },
  card: { label: 'Credit / Debit card', Icon: CreditCard },
  cod: { label: 'Cash / Pay on delivery', Icon: Banknote },
};
export const paymentLabel = k => PAYMENTS[k]?.label ?? k;
/** Radio list of payment methods; the wallet is disabled when it cannot cover `total`. */
export function PaymentSelector({
  value,
  onChange,
  total,
  methods = ['wallet', 'upi', 'card', 'cod'],
}) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const { balance } = useWallet();
  const walletOn = useWalletEnabled();
  return (
    <View style={s.card}>
      {methods.filter(k => k !== 'wallet' || walletOn).map((k, i) => {
        const { label, sub, Icon } = PAYMENTS[k];
        const low = k === 'wallet' && balance < total;
        const on = value === k;
        return (
          <Press
            key={k}
            disabled={low}
            onPress={() => onChange(k)}
            style={[
              s.row,
              i > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
              low && { opacity: 0.5 },
            ]}
          >
            <Icon size={20} color={colors.text} />
            <View style={{ flex: 1, marginLeft: 14 }}>
              <Text style={s.name}>{label}</Text>
              <Text style={s.muted}>
                {k === 'wallet'
                  ? low
                    ? `Balance ₹${balance} — not enough`
                    : `Balance ₹${balance}`
                  : sub ?? ' '}
              </Text>
            </View>
            {on ? (
              <View style={s.tick}>
                <Check size={14} color={colors.onPrimary} strokeWidth={3} />
              </View>
            ) : (
              <Circle size={22} color={colors.border} />
            )}
          </Press>
        );
      })}
    </View>
  );
}
const Line = ({ k, v, bold, green }) => {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  return (
  <View style={s.line}>
    <Text style={[s.lineK, bold && s.bold]}>{k}</Text>
    <Text style={[s.lineK, bold && s.bold, green && { color: colors.green }]}>
      {v}
    </Text>
  </View>
  );
};
/** Bill breakdown from `computeBill`; `rows` can add extra lines such as a visit fee. */
export function BillCard({ bill, label = 'Item total' }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.card}>
      <View style={{ padding: 14 }}>
        <Line k={label} v={`₹${bill.subtotal}`} />
        {bill.visit > 0 && <Line k="Visit fee" v={`₹${bill.visit}`} />}
        {bill.showDelivery !== false && (
          <Line
            k="Delivery fee"
            v={bill.delivery ? `₹${bill.delivery}` : 'FREE'}
            green={!bill.delivery}
          />
        )}
        {bill.discount > 0 && (
          <Line k={`Coupon (${bill.coupon})`} v={`-₹${bill.discount}`} green />
        )}
        {bill.tax > 0 && <Line k="GST (5%)" v={`₹${bill.tax}`} />}
        <View style={s.hr} />
        <Line k="To pay" v={`₹${bill.total}`} bold />
      </View>
    </View>
  );
}
export const Section = ({ title, right, children }) => {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={{ marginTop: 18 }}>
      <View style={s.secHead}>
        <Text style={s.secTitle}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
};
const makeStyles = colors => StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, ...shadow },
  row: { flexDirection: 'row', alignItems: 'center', padding: 14 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text },
  muted: { fontSize: 12, color: colors.muted, marginTop: 2 },
  tick: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
  },
  line: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  lineK: { fontSize: 14, color: colors.muted },
  bold: { color: colors.text, fontWeight: '600' },
  hr: { height: 1, backgroundColor: colors.border, marginVertical: 6 },
  secHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  secTitle: { fontSize: 16, fontWeight: '600', color: colors.text },
});
