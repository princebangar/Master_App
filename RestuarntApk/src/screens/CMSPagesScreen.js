import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { fs, lh, fw } from '../theme/typography';
import AppText from '../components/AppText';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ChevronDown, ChevronUp, CircleAlert, FileText, WifiOff } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useAppConfig } from '../context/AppConfigContext';
import { fetchAppConfig, fetchLegal } from '../api/appConfig';
import { Skeleton } from '../components/Skeleton';

/**
 * The policy pages the admin writes in Master settings (Terms, Privacy, Refund, Cancellation, Shipping).
 * Nothing here is written in the app: the list is whatever the admin has published, and each page's text is fetched when it is opened.
 * The last text of a page is kept on the phone, so it still opens with no internet.
 */
const KINDS = [
  { kind: 'terms', title: 'Terms & Conditions', desc: 'The rules for being a partner on the platform.' },
  { kind: 'privacy', title: 'Privacy Policy', desc: "How your data and your customers' data is handled." },
  { kind: 'refund', title: 'Refund Policy', desc: 'How refunds to customers are handled.' },
  { kind: 'cancellation', title: 'Cancellation Policy', desc: 'How order cancellations are handled.' },
  { kind: 'shipping', title: 'Shipping Policy', desc: 'How deliveries are handled.' },
];
const CACHE = 'partner.legal.';

export default function CMSPagesScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const cfg = useAppConfig();
  // The flags the app already holds from start-up show the list at once; a fresh answer replaces them.
  const [flags, setFlags] = useState(cfg.legal || {});
  const [list, setList] = useState(Object.values(cfg.legal || {}).some(Boolean) ? 'ready' : 'loading'); // loading | ready | error
  const [texts, setTexts] = useState({}); // kind -> { loading, text, failed }
  const [open, setOpen] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const autoOpened = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const loadText = useCallback(async kind => {
    setTexts(t => ({ ...t, [kind]: { loading: true, text: t[kind]?.text || '', failed: false } }));
    let next;
    try {
      const d = await fetchLegal(kind);
      const text = d?.text || '';
      AsyncStorage.setItem(CACHE + kind, text).catch(() => {});
      next = { loading: false, text, failed: false };
    } catch {
      let cached = '';
      try { cached = (await AsyncStorage.getItem(CACHE + kind)) || ''; } catch { /* no cache */ }
      next = { loading: false, text: cached, failed: !cached };
    }
    if (alive.current) setTexts(t => ({ ...t, [kind]: next }));
  }, []);

  const loadList = useCallback(async () => {
    try {
      const c = await fetchAppConfig();
      if (!alive.current) return;
      setFlags(c?.legal || {});
      setList('ready');
    } catch {
      // Offline: keep what the app already knew; with nothing known there is nothing to list.
      if (alive.current) setList(prev => (prev === 'ready' ? prev : 'error'));
    }
  }, []);

  useEffect(() => { loadList(); }, [loadList]);

  const pages = KINDS.filter(p => flags[p.kind]);

  // Open the first page by itself, once, so the screen is not just a list of closed cards.
  useEffect(() => {
    if (list === 'ready' && pages.length && !autoOpened.current) {
      autoOpened.current = true;
      setOpen(pages[0].kind);
      loadText(pages[0].kind);
    }
  }, [list, pages, loadText]);

  const toggle = kind => {
    if (open === kind) { setOpen(null); return; }
    setOpen(kind);
    if (!texts[kind] || texts[kind].failed) loadText(kind);
  };

  const refresh = async () => {
    setRefreshing(true);
    await loadList();
    if (open) await loadText(open);
    if (alive.current) setRefreshing(false);
  };

  const retry = () => { setList('loading'); loadList(); };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ paddingBottom: 40 }}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      <AppText style={styles.sectionTitle}>LEGAL & POLICY DOCUMENTS</AppText>

      {list === 'loading' && [0, 1, 2].map(i => (
        <View key={i} style={styles.card}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Skeleton width={36} height={36} radius={10} />
            <View style={{ flex: 1, gap: 8 }}>
              <Skeleton width="55%" height={13} radius={4} />
              <Skeleton width="85%" height={11} radius={4} />
            </View>
          </View>
        </View>
      ))}

      {list === 'error' && (
        <View style={styles.state}>
          <WifiOff color={colors.textMuted} size={32} />
          <AppText style={styles.stateTitle}>Could not load the policies</AppText>
          <AppText style={styles.stateSub}>Please try again. If you are offline, check your internet connection.</AppText>
          <TouchableOpacity style={styles.retry} onPress={retry} activeOpacity={0.85} accessibilityRole="button">
            <AppText style={styles.retryText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      )}

      {list === 'ready' && !pages.length && (
        <View style={styles.state}>
          <FileText color={colors.textMuted} size={32} />
          <AppText style={styles.stateTitle}>No policies published yet</AppText>
          <AppText style={styles.stateSub}>When the platform publishes its terms and policies, they will show up here.</AppText>
        </View>
      )}

      {list === 'ready' && pages.map(p => {
        const isOpen = open === p.kind;
        const t = texts[p.kind];
        return (
          <View key={p.kind} style={[styles.card, isOpen && styles.cardActive]}>
            <TouchableOpacity style={styles.cardHeader} onPress={() => toggle(p.kind)} activeOpacity={0.7} accessibilityRole="button" accessibilityState={{ expanded: isOpen }} accessibilityLabel={p.title}>
              <View style={styles.iconBox}>
                <FileText color={isOpen ? colors.primary : colors.textSecondary} size={18} />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <AppText style={[styles.cardTitle, isOpen && { color: colors.primary }]}>{p.title}</AppText>
                <AppText style={styles.cardSub}>{p.desc}</AppText>
              </View>
              {isOpen ? <ChevronUp color={colors.primary} size={18} /> : <ChevronDown color={colors.textMuted} size={18} />}
            </TouchableOpacity>

            {isOpen && (
              <View style={styles.contentBox}>
                {(!t || t.loading) && !t?.text ? (
                  <ActivityIndicator color={colors.primary} style={{ marginVertical: 14 }} />
                ) : t.failed ? (
                  <View style={{ alignItems: 'center', paddingVertical: 8, gap: 8 }}>
                    <CircleAlert color={colors.danger} size={20} />
                    <AppText style={styles.contentText}>Could not load this page.</AppText>
                    <TouchableOpacity onPress={() => loadText(p.kind)} style={styles.retry} activeOpacity={0.85} accessibilityRole="button">
                      <AppText style={styles.retryText}>Try again</AppText>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <AppText style={styles.contentText} selectable>{t.text || 'This page has not been published yet.'}</AppText>
                )}
              </View>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 12 },
  sectionTitle: { color: colors.textMuted, fontSize: fs.meta, fontWeight: fw.semibold, letterSpacing: 0.8, marginBottom: 10 },
  card: { backgroundColor: colors.surface, padding: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 10 },
  cardActive: { borderColor: colors.primary },
  cardHeader: { flexDirection: 'row', alignItems: 'center' },
  iconBox: { width: 36, height: 36, borderRadius: radius.sm, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
  cardSub: { color: colors.textSecondary, fontSize: fs.label, marginTop: 2, lineHeight: lh.label },
  contentBox: { backgroundColor: colors.cardBg, padding: 12, borderRadius: radius.sm, marginTop: 12, borderTopWidth: 1, borderTopColor: colors.borderLight },
  contentText: { color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary },
  state: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 8 },
  stateTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 6 },
  stateSub: { color: colors.textSecondary, fontSize: fs.secondary, textAlign: 'center', lineHeight: lh.secondary },
  retry: { minHeight: 40, paddingHorizontal: 20, borderRadius: radius.pill, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  retryText: { color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold },
});
