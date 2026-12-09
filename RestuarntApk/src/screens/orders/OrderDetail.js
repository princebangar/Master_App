import React, { useMemo } from 'react';
import { Linking, Modal, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import PickupCodeCard from './PickupCodeCard';
import AppText from '../../components/AppText';
import { Bike, Check, CircleAlert, CreditCard, Phone, Printer, Receipt, ShoppingBag, StickyNote, User, UtensilsCrossed } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { FormBar, FormHeader } from '../../components/FormKit';
import { Thumb, VegMark, useMint, useTone } from '../../components/InvKit';
import { OrderActions } from './OrderCard';
import BulkNote from './BulkNote';
import { STAGES, toneOf, TIMELINE, itemCount, itemsTotal, money, pickupLine, stageLabel, stageOf } from './orderStage';
import { fs, lh, fw } from '../../theme/typography';
import { ToastOverlay } from '../../context/ToastContext';

/** A titled white card, the same look as the cards on Home. */
function Block({ icon: Icon, title, children }) {
  const { colors, isDark } = useTheme();
  const MINT = useMint();
  const k = useMemo(() => mk(colors, MINT, isDark), [colors, MINT, isDark]);
  return (
    <View style={[k.block, { backgroundColor: colors.cardBg }]}>
      <View style={k.blockHead}>
        <View style={k.blockIcon}><Icon color={MINT.main} size={15} /></View>
        <AppText style={[k.blockTitle, { color: colors.text }]}>{title}</AppText>
      </View>
      {children}
    </View>
  );
}

const Row = ({ label, value, bold, tone, colors }) => {
  const { isDark } = useTheme();
  const MINT = useMint();
  const k = useMemo(() => mk(colors, MINT, isDark), [colors, MINT, isDark]);
  return (
  <View style={k.billRow}>
    <AppText style={[k.billLabel, { color: colors.textSecondary }, bold && { color: colors.text, fontWeight: fw.bold }]}>{label}</AppText>
    <AppText style={[k.billValue, { color: tone || colors.text }, bold && { fontSize: fs.section }]}>{value}</AppText>
  </View>
  );
};

/**
 * One order in full, over the list: its stage and the steps it has been through, the customer, the delivery partner, every dish,
 * the customer's note, the bill with what the outlet earns, and the next thing to do pinned at the bottom.
 */
export default function OrderDetail({ visible, ord, qc, vegControls, readOnly, busy, opening, onClose, onPrint, onAccept, onReject, onReady, onResend, onOpenOutlet }) {
  const { colors, isDark } = useTheme();
  const MINT = useMint();
  const tone = useTone();
  const s = useMemo(() => mk(colors, MINT, isDark), [colors, MINT, isDark]);
  if (!ord) return null;
  const stage = stageOf(ord);
  const base = toneOf(stage, MINT);
  const st = { ...base, fg: tone(base.fg), bg: tone(base.bg) };
  const cancelled = stage === 'cancelled';
  const at = TIMELINE.findIndex(t => t.stage === stage);
  const items = itemsTotal(ord);
  const other = Math.round((ord.totalAmount - items) * 100) / 100;
  const platform = Math.round((ord.totalAmount - ord.restaurantEarning) * 100) / 100;
  const showActions = !(readOnly && ord.canAct) || true;

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={[s.screen, { backgroundColor: colors.bg }]}>
        <FormHeader title={`Order #${ord.id}`} onBack={onClose} />
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
          {/* Stage and the steps so far */}
          <View style={[s.block, { backgroundColor: colors.cardBg }]}>
            <View style={s.heroTop}>
              <View style={[s.stage, { backgroundColor: st.bg }]}>
                <View style={[s.dot, { backgroundColor: st.fg }]} />
                <AppText style={[s.stageText, { color: st.fg }]}>{stageLabel(stage, qc)}</AppText>
              </View>
              <AppText style={[s.when, { color: colors.textMuted }]}>{ord.createdAt}</AppText>
            </View>
            <AppText style={[s.heroAmount, { color: colors.text }]}>{money(ord.totalAmount)}</AppText>
            <AppText style={[s.heroSub, { color: colors.textSecondary }]}>{`${itemCount(ord)} ${itemCount(ord) === 1 ? 'item' : 'items'} · ${ord.paymentMethod}`}</AppText>

            {cancelled ? (
              <View style={s.cancelBox}>
                <CircleAlert color={tone('#6B7280')} size={16} />
                <AppText style={s.cancelText}>{`Cancelled: ${ord.cancelReason || 'Cancelled by customer'}`}</AppText>
              </View>
            ) : (
              <View style={s.timeline}>
                {TIMELINE.map((t, i) => {
                  const finished = stage === 'delivered';
                  const done = finished || i < at;
                  const now = !finished && i === at;
                  return (
                    <View key={t.stage} style={s.step}>
                      <View style={s.stepTrack}>
                        <View style={[s.stepLine, i === 0 && { opacity: 0 }, (done || now) && { backgroundColor: MINT.main }]} />
                        <View style={[s.stepDot, (done || now) && { backgroundColor: MINT.main, borderColor: MINT.main }, now && s.stepNow]}>
                          {done && <Check color="#FFFFFF" size={11} strokeWidth={3.5} />}
                        </View>
                        <View style={[s.stepLine, i === TIMELINE.length - 1 && { opacity: 0 }, done && { backgroundColor: MINT.main }]} />
                      </View>
                      <AppText style={[s.stepLabel, { color: now ? MINT.deep : colors.textSecondary }, now && { fontWeight: fw.bold }]} numberOfLines={2}>
                        {qc && t.qcLabel ? t.qcLabel : t.label}
                      </AppText>
                    </View>
                  );
                })}
              </View>
            )}
          </View>

          {ord.bulk ? <BulkNote ord={ord} detail /> : null}

          {(stage === 'preparing' || stage === 'ready') && ord.pickupVerification?.status !== 'verified' ? <PickupCodeCard ord={ord} /> : null}

          <Block icon={User} title="Customer">
            <View style={s.person}>
              <View style={s.avatar}><AppText style={s.avatarText}>{(ord.customerName || 'C').trim().slice(0, 1).toUpperCase()}</AppText></View>
              <View style={{ flex: 1 }}>
                <AppText style={[s.personName, { color: colors.text }]} numberOfLines={1}>{ord.customerName}</AppText>
                <AppText style={[s.personSub, { color: colors.textSecondary }]} numberOfLines={1}>{ord.paymentMethod}</AppText>
              </View>
              <View style={[s.payChip, { backgroundColor: MINT.soft }]}><CreditCard color={MINT.main} size={12} /><AppText style={s.payChipText}>{ord.paymentStatus}</AppText></View>
            </View>
          </Block>

          {(ord.rider || stage === 'ready' || stage === 'out') && (
            <Block icon={Bike} title="Delivery partner">
              {ord.rider ? (
                <View style={s.person}>
                  <View style={[s.avatar, { backgroundColor: tone('#DBEAFE') }]}><Bike color={tone('#1D4ED8')} size={18} /></View>
                  <View style={{ flex: 1 }}>
                    <AppText style={[s.personName, { color: colors.text }]} numberOfLines={1}>{ord.rider.name}</AppText>
                    {!!(ord.rider.vehicle || ord.rider.phone) && <AppText style={[s.personSub, { color: colors.textSecondary }]} numberOfLines={1}>{[ord.rider.vehicle, ord.rider.phone].filter(Boolean).join(' · ')}</AppText>}
                  </View>
                  {!!ord.rider.phone && (
                    <TouchableOpacity style={s.call} onPress={() => Linking.openURL(`tel:${ord.rider.phone}`).catch(() => {})} accessibilityRole="button" accessibilityLabel={`Call ${ord.rider.name}`}>
                      <Phone color="#FFFFFF" size={15} />
                    </TouchableOpacity>
                  )}
                </View>
              ) : null}
              {(stage === 'ready' || stage === 'out') && <AppText style={[s.pickup, { color: colors.textSecondary }]}>{pickupLine(ord)}</AppText>}
            </Block>
          )}

          <Block icon={UtensilsCrossed} title={`Items (${itemCount(ord)})`}>
            {ord.items.map((it, i) => (
              <View key={i} style={[s.item, i > 0 && s.itemLine]}>
                <Thumb uri={it.image} size={46} radius={12} fallback={<UtensilsCrossed color={MINT.main} size={18} />} />
                <View style={{ flex: 1 }}>
                  <View style={s.itemName}>
                    {vegControls && <VegMark veg={it.isVeg} />}
                    <AppText style={[s.itemTitle, { color: colors.text }]} numberOfLines={2}>{it.name}</AppText>
                  </View>
                  <AppText style={[s.itemSub, { color: colors.textSecondary }]} numberOfLines={1}>{`${it.free === 'bogo' ? `${it.qty} free (Buy 1 Get 1)` : it.free ? `${it.qty} free gift` : `${it.qty} × ${money(it.price)}`}${it.variant ? ` · ${it.variant}` : ''}`}</AppText>
                </View>
                <AppText style={[s.itemTotal, { color: it.free ? colors.success : colors.text }]}>{it.free ? 'FREE' : money(it.price * it.qty)}</AppText>
              </View>
            ))}
          </Block>

          {!!ord.customerNote && (
            <Block icon={StickyNote} title={qc ? 'Customer note' : 'Chef instruction'}>
              <AppText style={[s.note, { color: colors.text }]}>{`"${ord.customerNote}"`}</AppText>
            </Block>
          )}

          <Block icon={Receipt} title="Bill">
            <Row colors={colors} label="Item total" value={money(items)} />
            {Math.abs(other) > 0.009 && <Row colors={colors} label={other > 0 ? 'Charges & taxes' : 'Discount'} value={`${other > 0 ? '' : '-'}${money(Math.abs(other))}`} />}
            <View style={s.rule} />
            <Row colors={colors} label="Order amount" value={money(ord.totalAmount)} bold />
            {platform > 0.009 && <Row colors={colors} label="Platform fee & taxes" value={`-${money(platform)}`} />}
            <View style={[s.earn, { backgroundColor: MINT.soft }]}>
              <AppText style={s.earnLabel}>Your earning</AppText>
              <AppText style={s.earnValue}>{money(ord.restaurantEarning)}</AppText>
            </View>
          </Block>

          <TouchableOpacity style={s.print} onPress={onPrint} activeOpacity={0.85} accessibilityRole="button">
            <Printer color={MINT.main} size={16} />
            <AppText style={s.printText}>{qc ? 'Share slip' : 'Share KOT'}</AppText>
          </TouchableOpacity>
        </ScrollView>

        {showActions && stage !== 'delivered' && (
          <FormBar>
            <OrderActions ord={ord} stage={stage} qc={qc} readOnly={readOnly} busy={busy} opening={opening} onAccept={onAccept} onReject={onReject} onReady={onReady} onResend={onResend} onOpenOutlet={onOpenOutlet} />
          </FormBar>
        )}
      </View>
      <ToastOverlay />
    </Modal>
  );
}

const mk = (colors, MINT, isDark) => StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: 16, paddingBottom: 110 },
  block: { borderRadius: 20, borderWidth: 1, borderColor: isDark ? colors.cardBorder : '#E3EFE8', padding: 14, marginBottom: 12 },
  blockHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  blockIcon: { width: 26, height: 26, borderRadius: 13, backgroundColor: MINT.soft, alignItems: 'center', justifyContent: 'center' },
  blockTitle: { fontSize: fs.body, fontWeight: fw.semibold },
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stage: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  stageText: { fontSize: fs.label, fontWeight: fw.semibold },
  when: { fontSize: fs.label, fontWeight: fw.semibold },
  heroAmount: { fontSize: fs.title, fontWeight: fw.bold, marginTop: 12, letterSpacing: -0.4 },
  heroSub: { fontSize: fs.label, fontWeight: fw.semibold, marginTop: 2 },
  cancelBox: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, backgroundColor: isDark ? 'rgba(148, 163, 184, 0.16)' : '#F1F5F9', borderRadius: 14, padding: 12 },
  cancelText: { flex: 1, color: isDark ? '#A8B3C2' : '#4B5563', fontSize: fs.secondary, fontWeight: fw.semibold, lineHeight: lh.secondary },
  timeline: { flexDirection: 'row', marginTop: 16 },
  step: { flex: 1, alignItems: 'center' },
  stepTrack: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
  stepLine: { flex: 1, height: 2, backgroundColor: isDark ? colors.border : '#DCE7E1' },
  stepDot: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: isDark ? colors.border : '#DCE7E1', backgroundColor: isDark ? colors.cardBg : '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  stepNow: { shadowColor: MINT.main, shadowOpacity: 0.5, shadowRadius: 6, shadowOffset: { width: 0, height: 0 }, elevation: 4 },
  stepLabel: { fontSize: fs.meta, fontWeight: fw.semibold, textAlign: 'center', marginTop: 6, paddingHorizontal: 1, minHeight: 24 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: MINT.soft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: MINT.deep, fontSize: fs.section, fontWeight: fw.semibold },
  personName: { fontSize: fs.body, fontWeight: fw.semibold },
  personSub: { fontSize: fs.label, fontWeight: fw.semibold, marginTop: 2 },
  payChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12 },
  payChipText: { color: MINT.deep, fontSize: fs.meta, fontWeight: fw.semibold },
  call: { width: 36, height: 36, borderRadius: 18, backgroundColor: MINT.main, alignItems: 'center', justifyContent: 'center' },
  pickup: { fontSize: fs.label, lineHeight: lh.label, marginTop: 10, fontWeight: fw.semibold },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9 },
  itemLine: { borderTopWidth: 1, borderTopColor: isDark ? colors.border : '#EEF3F0' },
  itemName: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  itemTitle: { flexShrink: 1, fontSize: fs.body, fontWeight: fw.semibold },
  itemSub: { fontSize: fs.label, marginTop: 3 },
  itemTotal: { fontSize: fs.body, fontWeight: fw.semibold },
  note: { fontSize: fs.secondary, lineHeight: lh.secondary, fontStyle: 'italic' },
  billRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 5 },
  billLabel: { fontSize: fs.secondary, fontWeight: fw.semibold },
  billValue: { fontSize: fs.secondary, fontWeight: fw.semibold },
  rule: { height: 1, backgroundColor: isDark ? colors.border : '#EEF3F0', marginVertical: 6 },
  earn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 11, marginTop: 8 },
  earnLabel: { color: MINT.deep, fontSize: fs.secondary, fontWeight: fw.semibold },
  earnValue: { color: MINT.deep, fontSize: fs.section, fontWeight: fw.semibold },
  print: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 44, borderRadius: 22, borderWidth: 1, borderColor: MINT.line, backgroundColor: isDark ? colors.cardBg : '#FFFFFF' },
  printText: { color: MINT.main, fontSize: fs.body, fontWeight: fw.semibold },
});
