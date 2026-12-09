import React, { useMemo } from 'react';
import { ActivityIndicator, Image, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import { Bike, CheckCircle2, ChefHat, ChevronRight, CircleAlert, PackageCheck, RefreshCw, Store, User, XCircle } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { imageUri } from '../../utils/imageUri';
import { useMint, useTone } from '../../components/InvKit';
import { STAGES, toneOf, itemCount, money, pickupLine, stageLabel, stageOf } from './orderStage';
import BulkNote, { BulkPill } from './BulkNote';
import { fs, lh, fw } from '../../theme/typography';

/** The one line (or pair of buttons) that says what to do next for an order in this stage. */
export function OrderActions({ ord, stage, qc, readOnly, busy, onAccept, onReject, onReady, onResend, onOpenOutlet, opening }) {
  const { colors, isDark } = useTheme();
  const MINT = useMint();
  const tone = useTone();
  const s = useMemo(() => styles(colors, MINT, isDark), [colors, MINT, isDark]);

  if (readOnly && !ord.canAct) {
    return (
      <TouchableOpacity style={[s.btn, s.btnMain, opening && { opacity: 0.6 }]} onPress={onOpenOutlet} disabled={opening} activeOpacity={0.85} accessibilityRole="button">
        <AppText style={s.btnMainText}>{opening ? 'Opening...' : qc ? 'Open this store to manage' : 'Open this outlet to manage'}</AppText>
      </TouchableOpacity>
    );
  }
  if (!readOnly && stage === 'new') {
    return (
      <View style={s.pair}>
        <TouchableOpacity style={[s.btn, s.btnDecline, busy && s.dim]} onPress={onReject} disabled={busy} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Decline order">
          <XCircle color={MINT.red} size={15} />
          <AppText style={s.btnDeclineText}>Decline</AppText>
        </TouchableOpacity>
        <TouchableOpacity style={[s.btn, s.btnMain, { flex: 1.6 }, busy && s.dim]} onPress={onAccept} disabled={busy} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Accept order">
          {busy ? <ActivityIndicator color="#FFFFFF" size="small" /> : <ChefHat color="#FFFFFF" size={15} />}
          <AppText style={s.btnMainText}>{qc ? 'Accept & pack' : 'Accept & cook'}</AppText>
        </TouchableOpacity>
      </View>
    );
  }
  // Accepted but no delivery partner has taken it: the kitchen can ask the nearby ones again.
  const resend = !readOnly && onResend && !ord.rider && (stage === 'preparing' || stage === 'ready') ? (
    <TouchableOpacity style={[s.btn, s.btnGhost, busy && s.dim]} onPress={onResend} disabled={busy} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Resend request to delivery partners">
      <RefreshCw color={MINT.main} size={15} />
      <AppText style={s.btnGhostText}>Resend to delivery partners</AppText>
    </TouchableOpacity>
  ) : null;
  if (!readOnly && stage === 'preparing') {
    return (
      <View style={{ gap: 8 }}>
        {ord.riderWaiting ? (
          <View style={[s.note, { backgroundColor: tone(STAGES.preparing.bg) }]} accessibilityRole="alert">
            <Bike color={tone(STAGES.preparing.fg)} size={15} />
            <AppText style={[s.noteText, { color: tone(STAGES.preparing.fg) }]}>{pickupLine(ord)}</AppText>
          </View>
        ) : null}
        <TouchableOpacity style={[s.btn, s.btnMain, busy && s.dim]} onPress={onReady} disabled={busy} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Mark ready">
          {busy ? <ActivityIndicator color="#FFFFFF" size="small" /> : <PackageCheck color="#FFFFFF" size={15} />}
          <AppText style={s.btnMainText}>{qc ? 'Mark ready for pickup' : 'Mark food ready'}</AppText>
        </TouchableOpacity>
        {resend}
      </View>
    );
  }
  if (stage === 'ready' || stage === 'out') {
    return (
      <View style={{ gap: 8 }}>
        <View style={[s.note, { backgroundColor: tone(STAGES[stage].bg) }]}>
          <Bike color={tone(STAGES[stage].fg)} size={15} />
          <AppText style={[s.noteText, { color: tone(STAGES[stage].fg) }]}>{pickupLine(ord)}</AppText>
        </View>
        {resend}
      </View>
    );
  }
  if (stage === 'delivered') {
    return (
      <View style={[s.note, { backgroundColor: tone(toneOf('delivered', MINT).bg) }]}>
        <CheckCircle2 color={tone(toneOf('delivered', MINT).fg)} size={15} />
        <AppText style={[s.noteText, { color: tone(toneOf('delivered', MINT).fg) }]}>Handed over and completed.</AppText>
      </View>
    );
  }
  if (stage === 'cancelled') {
    return (
      <View style={[s.note, { backgroundColor: tone('#F1F5F9') }]}>
        <CircleAlert color={tone('#6B7280')} size={15} />
        <AppText style={[s.noteText, { color: tone('#4B5563') }]} numberOfLines={2}>{`Cancelled: ${ord.cancelReason || 'Cancelled by customer'}`}</AppText>
      </View>
    );
  }
  return null;
}

/** An order as a compact card: stage and time, order number and amount, who and what, then what to do next. Tap it for the full details. */
export default function OrderCard({ ord, qc, readOnly, busy, opening, onOpen, onAccept, onReject, onReady, onResend, onOpenOutlet }) {
  const { colors, isDark } = useTheme();
  const MINT = useMint();
  const tone = useTone();
  const s = useMemo(() => styles(colors, MINT, isDark), [colors, MINT, isDark]);
  const stage = stageOf(ord);
  const base = toneOf(stage, MINT);
  const st = { ...base, fg: tone(base.fg), bg: tone(base.bg) };
  const pics = (ord.items || []).filter(it => it.image).slice(0, 4);
  const names = (ord.items || []).map(it => `${it.qty}x ${it.name}`).join(', ');
  const attention = stage === 'new' && !readOnly;

  return (
    <TouchableOpacity style={[s.card, attention && { borderColor: isDark ? 'rgba(248, 113, 113, 0.45)' : '#F3B1B1' }]} onPress={onOpen} activeOpacity={0.9} accessibilityRole="button" accessibilityLabel={`Order ${ord.id}, ${st.label}. Open details`}>
      {readOnly && (
        <View style={s.outletTag}>
          <Store color={MINT.main} size={11} />
          <AppText style={s.outletTagText} numberOfLines={1}>{ord.outletName || 'Outlet'}</AppText>
        </View>
      )}
      <View style={s.top}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={[s.stage, { backgroundColor: st.bg }]}>
            <View style={[s.dot, { backgroundColor: st.fg }]} />
            <AppText style={[s.stageText, { color: st.fg }]}>{stageLabel(stage, qc)}</AppText>
          </View>
          <BulkPill ord={ord} />
        </View>
        <AppText style={[s.time, { color: colors.textMuted }]}>{ord.createdAt}</AppText>
      </View>

      <View style={s.mid}>
        <View style={{ flex: 1 }}>
          <AppText style={[s.id, { color: colors.text }]} numberOfLines={1}>{`#${ord.id}`}</AppText>
          <View style={s.who}>
            <User color={colors.textSecondary} size={12} />
            <AppText style={[s.whoText, { color: colors.textSecondary }]} numberOfLines={1}>{`${ord.customerName} · ${itemCount(ord)} ${itemCount(ord) === 1 ? 'item' : 'items'}`}</AppText>
          </View>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <AppText style={[s.amount, { color: colors.text }]}>{money(ord.totalAmount)}</AppText>
          <AppText style={[s.pay, { color: colors.textMuted }]} numberOfLines={1}>{ord.paymentMethod}</AppText>
        </View>
      </View>

      <View style={s.itemsRow}>
        {pics.length > 0 && (
          <View style={s.pics}>
            {pics.map((it, i) => <Image key={i} source={{ uri: imageUri(it.image) }} style={[s.pic, i > 0 && { marginLeft: -10 }]} accessibilityIgnoresInvertColors />)}
          </View>
        )}
        <AppText style={[s.names, { color: colors.textSecondary }]} numberOfLines={2}>{names}</AppText>
        <ChevronRight color={colors.textMuted} size={16} />
      </View>

      <View style={s.actions}>
        {!readOnly && stage === 'new' && <View style={{ marginBottom: 8 }}><BulkNote ord={ord} /></View>}
        <OrderActions ord={ord} stage={stage} qc={qc} readOnly={readOnly} busy={busy} opening={opening} onAccept={onAccept} onReject={onReject} onReady={onReady} onResend={onResend} onOpenOutlet={onOpenOutlet} />
      </View>
    </TouchableOpacity>
  );
}

const styles = (colors, MINT, isDark) =>
  StyleSheet.create({
    card: { backgroundColor: colors.cardBg, borderRadius: 22, borderWidth: 1, borderColor: isDark ? colors.cardBorder : '#E3EFE8', padding: 14, marginBottom: 12, shadowColor: isDark ? '#000000' : MINT.deep, shadowOpacity: 0.07, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
    outletTag: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, backgroundColor: MINT.soft, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, marginBottom: 8, maxWidth: '100%' },
    outletTagText: { color: MINT.deep, fontSize: fs.meta, fontWeight: fw.semibold },
    top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    stage: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
    dot: { width: 6, height: 6, borderRadius: 3 },
    stageText: { fontSize: fs.label, fontWeight: fw.semibold },
    time: { fontSize: fs.label, fontWeight: fw.semibold },
    mid: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12 },
    id: { fontSize: fs.cardTitle, fontWeight: fw.semibold, letterSpacing: -0.2 },
    who: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 },
    whoText: { fontSize: fs.label, fontWeight: fw.semibold, flexShrink: 1 },
    amount: { fontSize: fs.section, fontWeight: fw.semibold },
    pay: { fontSize: fs.meta, fontWeight: fw.semibold, marginTop: 2, maxWidth: 120 },
    itemsRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: isDark ? colors.border : '#EEF3F0' },
    pics: { flexDirection: 'row', alignItems: 'center' },
    pic: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: isDark ? colors.cardBg : '#FFFFFF', backgroundColor: MINT.soft },
    names: { flex: 1, fontSize: fs.label, lineHeight: lh.label },
    actions: { marginTop: 12 },
    pair: { flexDirection: 'row', gap: 10 },
    btn: { flex: 1, height: 40, borderRadius: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
    btnMain: { backgroundColor: MINT.main },
    btnMainText: { color: '#FFFFFF', fontSize: fs.secondary, fontWeight: fw.semibold },
    btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: MINT.main },
    btnGhostText: { color: MINT.main, fontSize: fs.secondary, fontWeight: fw.semibold },
    btnDecline: { backgroundColor: MINT.redSoft, borderWidth: 1, borderColor: isDark ? 'rgba(248, 113, 113, 0.4)' : '#F5B5B5' },
    btnDeclineText: { color: MINT.red, fontSize: fs.secondary, fontWeight: fw.semibold },
    dim: { opacity: 0.55 },
    note: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 9 },
    noteText: { flex: 1, fontSize: fs.label, fontWeight: fw.semibold, lineHeight: lh.label },
  });
