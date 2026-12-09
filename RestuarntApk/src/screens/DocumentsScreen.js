import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { fs, lh, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { CheckCircle2, CircleAlert, Clock, WifiOff } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { useToast } from '../context/ToastContext';
import { useVocab } from '../utils/vertical';
import { fetchDocuments, saveDocuments } from '../api/restaurant';
import DocumentsForm from '../components/DocumentsForm';
import { Skeleton } from '../components/Skeleton';

const when = d => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/**
 * PAN, GST and FSSAI documents of a LIVE restaurant / store (signed in). What is on file stays in use; a change goes to the admin, and the
 * restaurant keeps trading meanwhile. If the admin turns it down, the reason shows here with what was sent, and the owner fixes it and sends it again.
 * (An applicant who was never approved cannot sign in: they have their own screen before sign-in, see ResubmitDocumentsScreen.)
 */
export default function DocumentsScreen() {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const V = useVocab();
  const { reload } = useRestaurant();
  const { showToast } = useToast() || {};
  const noun = V.isQc ? 'store' : 'restaurant';

  const [state, setState] = useState('loading'); // loading | ready | error
  const [doc, setDoc] = useState(null); // { values, review }
  const [version, setVersion] = useState(0); // a new form is built when fresh data arrives
  const [refreshing, setRefreshing] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    try {
      const d = await fetchDocuments();
      if (!alive.current) return;
      setDoc(d);
      setVersion(v => v + 1);
      setState('ready');
    } catch {
      if (alive.current) setState(prev => (prev === 'ready' ? prev : 'error'));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const refresh = async () => { setRefreshing(true); await load(); if (alive.current) setRefreshing(false); };

  const review = doc?.review || { status: 'none' };
  // The form starts from what the owner last sent (a waiting or turned-down request), else from what is on file.
  const sent = review.status === 'pending' || review.status === 'rejected' ? review.changes || {} : {};
  const pick = k => (sent[k] !== undefined ? sent[k] : doc?.values?.[k]);
  const initial = Object.fromEntries(['panNumber', 'nameOnPan', 'gstNumber', 'gstLegalName', 'fssaiNumber', 'fssaiExpiry'].map(k => [k, pick(k) ?? '']));
  initial.gstRegistered = Boolean(pick('gstRegistered'));
  const photoLinks = Object.fromEntries(['panImage', 'gstImage', 'fssaiImage'].map(k => [k, pick(k) || '']));

  const submit = async ({ text, photos }) => {
    const fd = new FormData();
    const add = (k, v) => { if (v !== undefined && v !== null && String(v) !== '') fd.append(k, String(v)); };
    Object.entries(text).forEach(([k, v]) => add(k, v));
    Object.entries(photos).forEach(([k, a]) => fd.append(k, { uri: a.uri, name: a.fileName || `${k}.jpg`, type: a.type || 'image/jpeg' }));
    const d = await saveDocuments(fd);
    if (!alive.current) return;
    setDoc(d);
    setVersion(v => v + 1);
    showToast?.({ type: 'success', title: 'Sent for review', message: 'The admin will check your documents. You keep taking orders meanwhile.', duration: 4000 });
    reload?.().catch(() => {});
  };

  if (state === 'loading') {
    return (
      <View style={s.screen}>
        <View style={s.content}>
          <Skeleton width="60%" height={20} radius={4} />
          <Skeleton height={84} radius={14} />
          <Skeleton height={64} radius={14} />
          <Skeleton height={64} radius={14} />
          <Skeleton height={64} radius={14} />
        </View>
      </View>
    );
  }

  if (state === 'error') {
    return (
      <View style={[s.screen, s.center]}>
        <WifiOff color={colors.textMuted} size={34} />
        <AppText style={s.stateTitle}>Could not load your documents.</AppText>
        <AppText style={s.stateSub}>Please try again. If you are offline, check your internet connection.</AppText>
        <TouchableOpacity style={s.retry} onPress={() => { setState('loading'); load(); }} activeOpacity={0.85} accessibilityRole="button">
          <AppText style={s.retryText}>Try again</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  const banner = {
    rejected: { Icon: CircleAlert, color: colors.danger, bg: colors.dangerLight, title: 'Documents Not Approved', text: review.reason ? `Reason: ${review.reason}` : 'The admin did not approve your last documents.', hint: `Fix what is wrong below and send it again. Your ${noun} keeps taking orders on the documents already on file.` },
    pending: { Icon: Clock, color: colors.warning, bg: colors.warningLight, title: 'Under Review', text: `Sent on ${when(review.submittedAt)}. The admin is checking it.`, hint: `You can still change something and send it again. Your ${noun} keeps taking orders meanwhile.` },
  }[review.status];

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={s.screen}
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
      >
        <View>
          <AppText style={s.title}>Your Documents</AppText>
          <AppText style={s.sub}>{`PAN, GST and FSSAI licence of your ${noun}. A change is checked by the admin before it goes on file.`}</AppText>
        </View>

        {banner ? (
          <View style={[s.banner, { backgroundColor: banner.bg, borderColor: banner.color }]}>
            <banner.Icon color={banner.color} size={20} />
            <View style={{ flex: 1 }}>
              <AppText style={[s.bannerTitle, { color: banner.color }]}>{banner.title}</AppText>
              <AppText style={[s.bannerText, { color: banner.color }]}>{banner.text}</AppText>
              <AppText style={s.bannerHint}>{banner.hint}</AppText>
            </View>
          </View>
        ) : (
          <View style={[s.banner, { backgroundColor: colors.successLight, borderColor: colors.success }]}>
            <CheckCircle2 color={colors.success} size={20} />
            <View style={{ flex: 1 }}>
              <AppText style={[s.bannerTitle, { color: colors.success }]}>Documents on File</AppText>
              <AppText style={s.bannerHint}>{review.status === 'approved' && review.reviewedAt ? `Your last change was approved on ${when(review.reviewedAt)}. ` : ''}If something changes (a renewed licence, a new PAN), update it here.</AppText>
            </View>
          </View>
        )}

        <DocumentsForm
          key={version}
          noun={noun}
          isQc={V.isQc}
          initial={initial}
          photoLinks={photoLinks}
          submitLabel={review.status === 'rejected' ? 'Send again for review' : 'Send for review'}
          onSubmit={submit}
          fine="Photos are stored privately. Only the admin can see them."
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const createStyles = colors => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, paddingBottom: 60, gap: 4 },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  title: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
  sub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, lineHeight: lh.secondary, marginBottom: 12 },
  banner: { flexDirection: 'row', gap: 10, borderRadius: radius.lg, borderWidth: 1, padding: 14, marginBottom: 4 },
  bannerTitle: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
  bannerText: { fontSize: fs.body, fontWeight: fw.semibold, marginTop: 3, lineHeight: lh.body },
  bannerHint: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 5, lineHeight: lh.secondary },
  stateTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 6 },
  stateSub: { color: colors.textSecondary, fontSize: fs.secondary, textAlign: 'center' },
  retry: { minHeight: 40, paddingHorizontal: 22, borderRadius: radius.pill, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  retryText: { color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold },
});
