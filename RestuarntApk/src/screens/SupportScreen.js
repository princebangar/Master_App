import React, { useState, useMemo, useCallback } from 'react';
import AddFab from '../components/AddFab';
import { useVocab } from '../utils/vertical';
import { View, StyleSheet, ScrollView, TouchableOpacity, Modal, RefreshControl, KeyboardAvoidingView, Platform } from 'react-native';
import AppText from '../components/AppText';
import { Field } from './auth/ui';
import { Headphones, X, ChevronDown, ChevronUp, AlertCircle, LifeBuoy } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { statusLabel } from '../utils/statusLabel';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';

const PRIORITIES = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'urgent', label: 'Urgent' },
];
const CATEGORIES = [
  { id: 'payout', label: 'Payout' },
  { id: 'orders', label: 'Orders' },
  { id: 'menu', label: 'Menu' },
  { id: 'account', label: 'Account' },
  { id: 'other', label: 'Other' },
];

export default function SupportScreen() {
  const { colors } = useTheme();
  const { isQc } = useVocab();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { supportTickets, sections, reloadSection, raiseTicket } = useRestaurant();
  const state = sections?.tickets;
  const tickets = supportTickets || [];

  const [modalVisible, setModalVisible] = useState(false);
  const [subject, setSubject] = useState('');
  const [issueDesc, setIssueDesc] = useState('');
  const [priority, setPriority] = useState('medium');
  const [category, setCategory] = useState('other');
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  const subjectErr = subject.trim().length < 3 ? 'Subject must be at least 3 characters.' : '';
  const descErr = issueDesc.trim().length < 10 ? 'Describe the issue in at least 10 characters.' : '';

  const retry = useCallback(() => reloadSection?.tickets?.(), [reloadSection]);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await reloadSection?.tickets?.(); } finally { setRefreshing(false); }
  }, [reloadSection]);

  const openForm = () => {
    setTouched(false);
    setModalVisible(true);
  };
  const closeForm = () => {
    if (!submitting) setModalVisible(false);
  };

  const handleCreateTicket = async () => {
    if (submitting) return;
    setTouched(true);
    if (subjectErr || descErr) return;
    setSubmitting(true);
    let ok = false;
    try {
      ok = await raiseTicket({ subject: subject.trim(), description: issueDesc.trim(), priority, category });
    } finally {
      setSubmitting(false);
    }
    if (ok) {
      setSubject('');
      setIssueDesc('');
      setPriority('medium');
      setCategory('other');
      setTouched(false);
      setModalVisible(false);
    }
  };

  const statusColors = status => {
    if (status === 'Resolved') return { bg: colors.successLight, fg: colors.success };
    if (status === 'Closed') return { bg: colors.cardBg, fg: colors.textSecondary };
    return { bg: colors.warningLight, fg: colors.warning };
  };

  const renderChips = (opts, value, onChange, label) => (
    <View style={styles.chipRow}>
      {opts.map(o => {
        const on = value === o.id;
        return (
          <TouchableOpacity
            key={o.id}
            style={[styles.optChip, on && styles.optChipOn]}
            onPress={() => onChange(o.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${label} ${o.label}`}
          >
            <AppText style={[styles.optChipText, on && { color: colors.primary }]}>{o.label}</AppText>
          </TouchableOpacity>
        );
      })}
    </View>
  );

  return (
    <View style={styles.root}>
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} tintColor={colors.primary} />}
    >
      <View style={styles.careCard}>
        <View style={styles.careIconBox}>
          <Headphones color={colors.primary} size={24} />
        </View>
        <View style={{ flex: 1, marginLeft: 12 }}>
          <AppText style={styles.careTitle}>{isQc ? 'Store Partner Helpdesk' : 'Restaurant Partner Helpdesk'}</AppText>
          <AppText style={styles.careSub}>Raise a ticket for orders, payouts, menu or account issues. Replies show up here.</AppText>
        </View>
      </View>

      <View style={styles.ticketsHeader}>
        <AppText style={styles.sectionTitle}>Your Support Tickets</AppText>
      </View>

      {state === 'loading' && (
        <SkeletonScreen label="Loading tickets">
          {[1, 2, 3].map(n => (
            <View key={n} style={styles.ticketCard}>
              <Skeleton width={90} height={12} radius={4} />
              <Skeleton width="80%" height={12} radius={4} style={{ marginTop: 10 }} />
              <Skeleton width={70} height={10} radius={4} style={{ marginTop: 12 }} />
            </View>
          ))}
        </SkeletonScreen>
      )}

      {state === 'error' && (
        <View style={styles.stateBox}>
          <AlertCircle color={colors.danger} size={28} />
          <AppText style={styles.stateTitle}>Could not load tickets.</AppText>
          <TouchableOpacity style={styles.retryBtn} onPress={retry} accessibilityRole="button" accessibilityLabel="Try again">
            <AppText style={styles.retryText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      )}

      {state === 'ready' && tickets.length === 0 && (
        <View style={styles.stateBox}>
          <LifeBuoy color={colors.textMuted} size={28} />
          <AppText style={styles.stateTitle}>No tickets yet. Raise one if you need help.</AppText>
        </View>
      )}

      {state === 'ready' && tickets.map(tck => {
        const sc = statusColors(tck.status);
        const open = expandedId === tck.id;
        const Chev = open ? ChevronUp : ChevronDown;
        return (
          <TouchableOpacity
            key={tck.id}
            style={styles.ticketCard}
            activeOpacity={0.85}
            onPress={() => setExpandedId(open ? null : tck.id)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`Ticket ${tck.id}, ${tck.subject}, ${tck.status}`}
          >
            <View style={styles.ticketTop}>
              <AppText style={styles.ticketId}>{tck.id}</AppText>
              <View style={[styles.ticketStatusBadge, { backgroundColor: sc.bg }]}>
                <AppText style={[styles.ticketStatusText, { color: sc.fg }]}>{statusLabel(tck.status)}</AppText>
              </View>
            </View>

            <AppText style={styles.ticketSubject}>{tck.subject}</AppText>

            <View style={styles.ticketMeta}>
              <AppText style={styles.ticketDate}>Raised: {tck.date}</AppText>
              <Chev color={colors.textMuted} size={16} />
            </View>

            {open && (
              <View style={styles.ticketBody}>
                <AppText style={styles.bodyLabel}>Description</AppText>
                <AppText style={styles.bodyText}>{tck.description}</AppText>
                {tck.adminResponse ? (
                  <View style={styles.replyBox}>
                    <AppText style={styles.bodyLabel}>
                      Reply from support{tck.respondedAt ? ` - ${tck.respondedAt}` : ''}
                    </AppText>
                    <AppText style={[styles.bodyText, { color: colors.text }]}>{tck.adminResponse}</AppText>
                  </View>
                ) : (
                  <AppText style={[styles.ticketDate, { marginTop: 10 }]}>No reply from support yet.</AppText>
                )}
              </View>
            )}
          </TouchableOpacity>
        );
      })}

      <View style={{ height: 40 }} />

      <Modal statusBarTranslucent navigationBarTranslucent visible={modalVisible} transparent animationType="slide" onRequestClose={closeForm}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalOverlay, { paddingBottom: kb }]}>
            <ScrollView
              style={{ flexGrow: 0 }}
              contentContainerStyle={[styles.modalContent, { paddingBottom: (kb > 0 ? 0 : insets.bottom) + 20 }]}
              keyboardShouldPersistTaps="handled"
            >
              <View style={styles.modalHeader}>
                <AppText style={styles.modalHeading}>New support ticket</AppText>
                <TouchableOpacity style={styles.closeBtn} onPress={closeForm} accessibilityRole="button" accessibilityLabel="Close">
                  <X color={colors.text} size={22} />
                </TouchableOpacity>
              </View>

              <Field
                required
                label="Subject"
                placeholder="e.g. Settlement issue, order dispute, menu error"
                value={subject}
                onChangeText={setSubject}
                editable={!submitting}
                maxLength={120}
                error={touched ? subjectErr : ''}
              />
              <Field
                required
                label="Describe the issue"
                placeholder="Enter order ID or transaction details"
                multiline
                numberOfLines={4}
                value={issueDesc}
                onChangeText={setIssueDesc}
                editable={!submitting}
                error={touched ? descErr : ''}
              />

              <AppText style={styles.inputLabel}>Priority</AppText>
              {renderChips(PRIORITIES, priority, setPriority, 'Priority')}

              <AppText style={styles.inputLabel}>Category</AppText>
              {renderChips(CATEGORIES, category, setCategory, 'Category')}

              <TouchableOpacity
                style={[styles.submitTicketBtn, submitting && styles.submitDisabled]}
                onPress={handleCreateTicket}
                disabled={submitting}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityState={{ disabled: submitting }}
              >
                <AppText style={styles.submitTicketText}>{submitting ? 'Sending...' : 'Submit to support team'}</AppText>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
        <ToastOverlay />
      </Modal>
    </ScrollView>
    <AddFab onPress={openForm} label="New ticket" />
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  careCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    padding: 16,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 14,
  },
  careIconBox: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  careTitle: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  careSub: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 2,
  },
  contactRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 20,
  },
  callBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    paddingVertical: 12,
    borderRadius: radius.sm,
    gap: 6,
  },
  callBtnText: {
    color: colors.white,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  whatsappBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    paddingVertical: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    gap: 6,
  },
  whatsappBtnText: {
    color: colors.success,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  root: { flex: 1, backgroundColor: colors.bg },
  ticketsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
  },
  raiseBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.cardBg,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    gap: 4,
  },
  raiseBtnText: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  ticketCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 10,
  },
  ticketTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  ticketId: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  ticketStatusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  statusResolved: {
    backgroundColor: colors.successLight,
  },
  statusReview: {
    backgroundColor: colors.warningLight,
  },
  ticketStatusText: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  ticketSubject: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 6,
  },
  ticketMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  ticketDate: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  ticketMessages: {
    color: colors.textSecondary,
    fontSize: fs.meta,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  optChip: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.cardBg },
  optChipOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  optChipText: { color: colors.textSecondary, fontSize: fs.meta, fontWeight: fw.semibold },
  errText: { color: colors.danger, fontSize: fs.meta, marginTop: 4 },
  closeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  stateBox: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 20, gap: 8 },
  stateTitle: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold, textAlign: 'center' },
  retryBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 20, borderRadius: radius.sm, backgroundColor: colors.primary, marginTop: 4 },
  retryText: { color: colors.white, fontSize: fs.label, fontWeight: fw.semibold },
  ticketBody: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.borderLight },
  bodyLabel: { color: colors.textMuted, fontSize: fs.meta, fontWeight: fw.semibold, letterSpacing: 0.6, marginBottom: 3 },
  bodyText: { color: colors.textSecondary, fontSize: fs.meta, lineHeight: lh.meta },
  replyBox: { marginTop: 10, padding: 10, borderRadius: radius.sm, backgroundColor: colors.primaryLight },
  submitDisabled: { opacity: 0.55 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: 20,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalHeading: {
    color: colors.text,
    fontSize: fs.body,
    fontWeight: fw.semibold,
  },
  inputLabel: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 10,
    marginBottom: 6,
  },
  inputField: {
    backgroundColor: colors.cardBg,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    fontSize: fs.meta,
  },
  submitTicketBtn: {
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 20,
    marginBottom: 20,
    minHeight: 44,
    justifyContent: 'center',
  },
  submitTicketText: {
    color: colors.white,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
});

