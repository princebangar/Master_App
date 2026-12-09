import React, { useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Share as RNShare } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  XCircle,
  FileText,
  Receipt,
  Headset,
  ChevronRight,
  Wallet as WalletIcon,
} from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader } from '../components/Common';
import { Btn, EmptyState, useToast } from '../components/Kit';
import Press from '../components/Pressable';
import { useWallet } from '../navigation/WalletContext';
import { txnDateTime, txnKind } from '../components/WalletParts';
import { formatMoney } from '../utils/money';
import { haptic } from '../utils/haptics';

// Native helpers, loaded lazily: an APK built before these were added has no native side, and then sharing falls back to text.
const loadViewShot = () => {
  try {
    return require('react-native-view-shot');
  } catch {
    return null;
  }
};
const loadShare = () => {
  try {
    return require('react-native-share').default;
  } catch {
    return null;
  }
};

const STATUS = {
  completed: { label: 'Completed', icon: CheckCircle2, tone: 'green' },
  success: { label: 'Completed', icon: CheckCircle2, tone: 'green' },
  pending: { label: 'Pending', icon: Clock, tone: 'warning' },
  failed: { label: 'Failed', icon: XCircle, tone: 'danger' },
};
const statusOf = s => STATUS[String(s || 'completed').toLowerCase()] || { label: String(s), icon: CheckCircle2, tone: 'green' };

const receiptText = (t, when) =>
  [
    'Aodo Wallet - transaction receipt',
    `${t.credit ? 'Added' : 'Deducted'}: ${t.credit ? '+' : '-'}Rs ${formatMoney(t.amt)}`,
    `For: ${t.t}`,
    `Status: ${statusOf(t.status).label}`,
    when ? `Date: ${when}` : null,
    `Transaction ID: ${t.id}`,
    t.orderId ? `Order ID: ${t.orderNumber || t.orderId}` : null,
    t.paymentId ? `Payment ID: ${t.paymentId}` : null,
  ]
    .filter(Boolean)
    .join('\n');

/** One labelled value in the receipt. `selectable` lets the customer long-press to copy it. */
function Row({ label, value, selectable, mono, last }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={[s.row, !last && s.rowDivider]}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={[s.rowValue, mono && s.mono]} selectable={selectable} numberOfLines={selectable ? 2 : 1}>
        {value}
      </Text>
    </View>
  );
}

/** One wallet move in full: amount, status, when, its ids, the balance after it; share as an image or as text. */
export default function WalletTxnScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { params } = useRoute();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const { txns } = useWallet();
  const shotRef = useRef(null);
  const busy = useRef(false);
  const [sharing, setSharing] = useState('');

  const t = txns.find(x => x.id === String(params?.id));
  if (!t)
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Transaction details" />
        <EmptyState
          icon={WalletIcon}
          title="Transaction not found"
          body="It may have been moved off the latest list. Go back and open it again."
          actionLabel="Back to wallet"
          onAction={() => nav.goBack()}
        />
      </View>
    );

  const when = txnDateTime(t.at) || t.d;
  const st = statusOf(t.status);
  const tone = { green: colors.green, warning: colors.warning || colors.primary, danger: colors.danger }[st.tone];
  const Dir = t.credit ? ArrowDownLeft : ArrowUpRight;
  const StIcon = st.icon;

  const shareText = async () => {
    try {
      await RNShare.share({ message: receiptText(t, when), title: 'Wallet transaction' });
    } catch (e) {
      toast.show('Could not open share', { tone: 'error' });
    }
  };

  const run = (kind, fn) => async () => {
    if (busy.current) return;
    busy.current = true;
    setSharing(kind);
    haptic('light');
    try {
      await fn();
    } finally {
      busy.current = false;
      setSharing('');
    }
  };

  const shareImage = async () => {
    const shot = loadViewShot();
    const share = loadShare();
    if (!shot?.captureRef || !share?.open || !shotRef.current) return shareText();
    let uri;
    try {
      uri = await shot.captureRef(shotRef, { format: 'png', quality: 1, result: 'tmpfile' });
    } catch {
      return shareText(); // no native screenshot in this build
    }
    try {
      await share.open({
        url: uri.startsWith('file://') ? uri : `file://${uri}`,
        type: 'image/png',
        message: `Aodo Wallet receipt - ${t.id}`,
        failOnCancel: false,
      });
    } catch (e) {
      if (!/cancel|did not share/i.test(String(e?.message || e))) toast.show('Could not share the receipt', { tone: 'error' });
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Transaction details" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32 }}>
        <Animated.View entering={FadeInDown.duration(320)}>
          {/* everything in this view goes into the shared screenshot */}
          <View ref={shotRef} collapsable={false} style={s.receipt}>
            <View style={[s.dirIcon, { backgroundColor: t.credit ? colors.greenLight : colors.dangerLight }]}>
              <Dir size={26} color={t.credit ? colors.green : colors.danger} />
            </View>
            <Text style={s.kind}>{txnKind(t)}</Text>
            <Text
              style={[s.amount, { color: t.credit ? colors.green : colors.danger }]}
              accessibilityLabel={`${t.credit ? 'Added' : 'Deducted'} ${formatMoney(t.amt)} rupees`}
            >
              {t.credit ? '+' : '-'}₹{formatMoney(t.amt)}
            </Text>
            <Text style={s.title} numberOfLines={2}>{t.t}</Text>
            <View style={[s.pill, { borderColor: tone }]}>
              <StIcon size={14} color={tone} />
              <Text style={[s.pillText, { color: tone }]}>{st.label}</Text>
            </View>
            <Text style={s.when}>{when}</Text>

            <View style={s.cut} />

            <Row label="Transaction ID" value={t.id} selectable mono />
            <Row label="Type" value={txnKind(t)} />
            <Row label={t.credit ? 'Credited to' : 'Debited from'} value="Aodo Wallet" />
            {t.orderId ? <Row label="Order ID" value={String(t.orderNumber || t.orderId)} selectable mono /> : null}
            {t.paymentId ? <Row label="Payment ID" value={t.paymentId} selectable mono /> : null}
            {t.gatewayOrderId ? <Row label="Gateway reference" value={t.gatewayOrderId} selectable mono /> : null}
            {t.note ? <Row label="Note" value={t.note} /> : null}
            <Row label="Balance after" value={`₹${formatMoney(t.balanceAfter)}`} last />

            <View style={s.brand}>
              <WalletIcon size={14} color={colors.muted} />
              <Text style={s.brandText}>Aodo Wallet</Text>
            </View>
          </View>
        </Animated.View>

        <Text style={s.hint}>Long-press an ID to copy it.</Text>

        <Btn
          title="Share receipt"
          loading={sharing === 'image'}
          disabled={!!sharing}
          onPress={run('image', shareImage)}
          style={{ marginTop: 16 }}
        />
        <Btn
          title="Share as text"
          outline
          loading={sharing === 'text'}
          disabled={!!sharing}
          onPress={run('text', shareText)}
          style={{ marginTop: 12 }}
        />

        <View style={s.links}>
          {t.orderId ? (
            <Press
              style={[s.link, s.rowDivider]}
              onPress={() => nav.navigate('OrderDetail', { id: String(t.orderId), ...(t.orderType ? { type: t.orderType } : {}) })}
              accessibilityRole="button"
              accessibilityLabel="View order"
            >
              <Receipt size={20} color={colors.primary} />
              <Text style={s.linkText}>View order</Text>
              <ChevronRight size={18} color={colors.muted} />
            </Press>
          ) : null}
          <Press
            style={s.link}
            onPress={() => nav.navigate('Help')}
            accessibilityRole="button"
            accessibilityLabel="Get help with this transaction"
          >
            <Headset size={20} color={colors.primary} />
            <Text style={s.linkText}>Need help with this transaction?</Text>
            <ChevronRight size={18} color={colors.muted} />
          </Press>
        </View>
        <View style={s.textOnly}>
          <FileText size={14} color={colors.muted} />
          <Text style={s.hintInline}>The receipt is made on your phone; money moves only on our servers.</Text>
        </View>
      </ScrollView>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    receipt: { backgroundColor: colors.surface, borderRadius: radius.xl || radius.lg, padding: 20, alignItems: 'stretch', borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    dirIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
    kind: { textAlign: 'center', fontSize: 13, color: colors.muted, marginTop: 12, fontWeight: '600' },
    amount: { textAlign: 'center', fontSize: 36, lineHeight: 44, fontWeight: '800', letterSpacing: -0.5, marginTop: 4 },
    title: { textAlign: 'center', fontSize: 16, fontWeight: '600', color: colors.text, marginTop: 4 },
    pill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 4, marginTop: 12 },
    pillText: { fontSize: 12, fontWeight: '700' },
    when: { textAlign: 'center', fontSize: 13, color: colors.muted, marginTop: 8 },
    cut: { borderTopWidth: 1, borderStyle: 'dashed', borderColor: colors.border, marginTop: 20, marginBottom: 4 },
    row: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingVertical: 12, gap: 16 },
    rowDivider: { borderBottomWidth: 1, borderBottomColor: colors.borderLight },
    rowLabel: { fontSize: 13, color: colors.muted },
    rowValue: { flex: 1, textAlign: 'right', fontSize: 14, fontWeight: '600', color: colors.text },
    mono: { fontSize: 13, letterSpacing: 0.2 },
    brand: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 16 },
    brandText: { fontSize: 12, color: colors.muted, fontWeight: '600' },
    hint: { fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 12 },
    links: { backgroundColor: colors.surface, borderRadius: radius.lg, marginTop: 20, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.borderLight },
    link: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
    linkText: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
    textOnly: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 16, paddingHorizontal: 4 },
    hintInline: { flex: 1, fontSize: 12, color: colors.muted },
  });
