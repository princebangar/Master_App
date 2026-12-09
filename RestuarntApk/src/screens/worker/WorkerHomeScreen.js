import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Dimensions, RefreshControl, ScrollView, StatusBar, TextInput, TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, ChevronRight, ClipboardList, FileText, House, LifeBuoy, LogOut, User, Wallet, Wrench } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { Alert } from '../../components/AppAlert';
import * as worker from '../../api/worker';
import { Button, Chip, Field, GhostButton } from '../auth/ui';
import TabBar from '../../components/TabBar';
import useKeyboardHeight from '../../utils/useKeyboardHeight';
import useWorkerJobs from './useWorkerJobs';
import HomeTab from './HomeTab';
import BookingsTab from './BookingsTab';
import EarningsSummary from './EarningsSummary';
import WalletSection from './WalletSection';
import SupportPanel from './SupportPanel';
import { OverlayPrompt, OverlayRow, BackgroundRunRow } from '../../components/OverlayPermission';
import { startPush } from '../../utils/push';

const TABS = [
  { key: 'home', label: 'Home', Icon: House },
  { key: 'bookings', label: 'Bookings', Icon: ClipboardList },
  { key: 'earnings', label: 'Earnings', Icon: Wallet },
  { key: 'profile', label: 'Profile', Icon: User },
];

const DOC_STATE = {
  approved: { text: 'Approved', tone: 'success' },
  rejected: { text: 'Turned away', tone: 'danger' },
  pending: { text: 'Under review', tone: 'warning' },
};

/**
 * What an approved home-services worker sees after signing in, in four tabs behind a bottom bar:
 *  - Home: the online switch, new requests, today's numbers, the job in hand, performance and what is left to do;
 *  - Bookings: New / Upcoming / Ongoing / Completed / Cancelled;
 *  - Earnings: what they earned, how it was paid, and the wallet (read again each time the tab is opened);
 *  - Profile: details, services, documents, pop-up permissions, help, sign out, closing the account.
 * The live job state (useWorkerJobs) is kept here, once, so every tab shows the same jobs and the polling and place sharing never stop
 * while another tab is open.
 */
export default function WorkerHomeScreen() {
  const { colors, isDark } = useTheme(); // light, set at sign-in (no theme switch here); does not follow the phone's dark mode
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight(); // Android draws edge to edge: the keyboard overlays the window, so the frame pads itself by it
  const { partner, signOut, setWorkerProfile } = useAuth();
  const { showToast } = useToast();
  const J = useWorkerJobs();
  const [tab, setTab] = useState('home');
  const [filter, setFilter] = useState('upcoming');
  const [walletKey, setWalletKey] = useState(0);
  const [past, setPast] = useState(null); // the finished jobs (completed + cancelled) as the server sent them; null while loading
  const [pastError, setPastError] = useState('');
  const [wallet, setWallet] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [picked, setPicked] = useState(partner?.serviceIds || []);
  const [details, setDetails] = useState({ name: partner?.name || '', address: partner?.address || '', city: partner?.city || '' });
  const [busy, setBusy] = useState('');
  const [servicesOpen, setServicesOpen] = useState(false); // the services list is long: shown folded, the rest of the Profile stays within reach
  const [refreshing, setRefreshing] = useState(false);
  // the support panel: null = closed; {} = my tickets; { bookingId, bookingNumber, serviceName } = a new ticket about that job
  const [support, setSupport] = useState(null);
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // (the field is lifted until about 96 px clear of the keyboard, so its whole box and the next field's top show)
  // With the keyboard up the frame ends above it, but a ScrollView does not move the field being typed in into view by itself (a code or
  // address field low on the page stayed half hidden). So: after the keyboard opens, and after each tap inside a page, the focused field is
  // scrolled up until it sits clear of the keyboard.
  const scrollRefs = useRef({});
  const offsets = useRef({});
  const kbRef = useRef(0);
  kbRef.current = kb;
  const tabRef = useRef('home');
  tabRef.current = tab;
  const reveal = useCallback(() => {
    const input = TextInput.State.currentlyFocusedInput?.();
    const sv = scrollRefs.current[tabRef.current];
    if (!input || !sv || !kbRef.current) return;
    input.measureInWindow((x, y, w, h) => {
      const over = y + h - (Dimensions.get('window').height - kbRef.current - 96);
      if (over > 0) sv.scrollTo({ y: (offsets.current[tabRef.current] || 0) + over, animated: true });
    });
  }, []);
  useEffect(() => {
    if (!kb) return undefined;
    const t = setTimeout(reveal, 200); // after the frame has shrunk above the keyboard
    return () => clearTimeout(t);
  }, [kb, tab, reveal]);

  // Back from any other tab goes to Home first, like the other tab apps
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab !== 'home') { setTab('home'); return true; }
      return false;
    });
    return () => sub.remove();
  }, [tab]);

  const loadPast = useCallback(async () => {
    try {
      const d = await worker.myJobs('past');
      if (!alive.current) return;
      setPast(d.jobs || []);
      setPastError('');
    } catch (e) {
      if (alive.current) setPastError(e?.message || 'Could not load your finished jobs.');
    }
  }, []);
  const loadWallet = useCallback(async () => {
    try { const w = await worker.getWallet(); if (alive.current) setWallet(w); } catch { /* the Home "to do" list simply omits the money items */ }
  }, []);
  useEffect(() => { loadPast(); loadWallet(); }, [loadPast, loadWallet]);
  // a job leaving the held list (finished, paid or cancelled) means the finished lists changed
  const heldCount = J.jobs ? J.jobs.length : -1;
  useEffect(() => { if (heldCount >= 0) loadPast(); }, [heldCount, loadPast]);

  const selectTab = k => {
    if (k === 'earnings') setWalletKey(n => n + 1); // a fresh read of the wallet each time
    if (k === 'earnings' || k === 'bookings') loadPast();
    if (k === 'home' || k === 'earnings') loadWallet();
    setTab(k);
  };
  const goTab = (k, f) => { if (f) setFilter(f); selectTab(k); };

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const [c, me] = await Promise.all([worker.onboardingConfig(), worker.getMe()]);
      if (!alive.current) return;
      setCfg(c);
      setWorkerProfile(me);
      setPicked(me.serviceIds || []);
      setDetails({ name: me.name || '', address: me.address || '', city: me.city || '' });
    } catch (e) {
      if (alive.current) setLoadError(e?.message || 'Could not load your account.');
    }
  }, [setWorkerProfile]);
  useEffect(() => { load(); }, [load]);
  // job requests are pushed to this phone: keep its token with the worker's account
  useEffect(() => startPush(() => {}, { save: worker.savePushToken, remove: worker.removePushToken }), []);

  const guarded = async (name, fn) => {
    if (inFlight.current) return; // one request at a time: a double tap must not send twice
    inFlight.current = true;
    setBusy(name);
    try { await fn(); } catch (e) { showToast({ type: 'error', title: 'Could not save', message: e?.message || 'Please try again.', duration: 4000 }); } finally { inFlight.current = false; if (alive.current) setBusy(''); }
  };

  const toggle = id => setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]));
  const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
  const servicesChanged = !same(picked, partner?.serviceIds || []);
  const detailsChanged = details.name.trim() !== (partner?.name || '') || details.address.trim() !== (partner?.address || '') || details.city.trim() !== (partner?.city || '');

  const saveServices = () => guarded('services', async () => {
    if (!picked.length) throw new Error('Keep at least one service.');
    const me = await worker.setServices(picked);
    setWorkerProfile(me);
    showToast({ type: 'success', title: 'Saved', message: 'Your services are updated.', duration: 2500 });
  });
  const saveDetails = () => guarded('details', async () => {
    if (details.name.trim().length < 2) throw new Error('Enter your name.');
    if (details.address.trim().length < 3) throw new Error('Enter your address.');
    if (details.city.trim().length < 2) throw new Error('Enter your city.');
    const fd = worker.buildForm({ name: details.name.trim(), address: details.address.trim(), city: details.city.trim() }, {});
    const me = await worker.updateMe(fd);
    setWorkerProfile(me);
    showToast({ type: 'success', title: 'Saved', message: 'Your details are updated.', duration: 2500 });
  });
  const closeAccount = () => Alert.alert('Close your account?', 'You will stop getting jobs and be signed out. You can sign up again later with the same number.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Close account', style: 'destructive', onPress: () => guarded('close', async () => {
      try { await worker.deleteMe(); } catch (e) {
        // The server refuses while money or a job is still open (409, details.code): say why, and lead to the place that settles it.
        const code = e?.data?.details?.code || e?.data?.code;
        if (e?.status !== 409 || !code) throw e;
        const money = ['BALANCE_LEFT', 'DUES_OWED', 'WITHDRAWAL_OPEN'].includes(code);
        Alert.alert('Your account is still open', e.message, [
          { text: 'OK', style: 'cancel' },
          { text: money ? 'Open Earnings' : 'Open Bookings', onPress: () => selectTab(money ? 'earnings' : 'bookings') },
        ]);
        return;
      }
      await signOut();
    }) },
  ]);

  const confirmSignOut = () => Alert.alert('Sign out?', 'You will not get new jobs on this phone until you sign in again.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out', style: 'destructive', onPress: signOut },
  ]);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([load(), J.poll(), J.loadJobs(), loadPast(), loadWallet()]);
    if (alive.current) setRefreshing(false);
  };
  const card = { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginTop: 14 };
  const h = { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold };
  const title = { color: colors.text, fontSize: fs.title, fontWeight: fw.bold };
  const rowCard = [card, { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }];
  // every tab stays mounted (Home keeps polling for requests while another tab is open); the inactive ones are only hidden
  const pane = key => ({ flex: 1, display: tab === key ? 'flex' : 'none' });
  const scrollFor = key => ({
    ref: r => { scrollRefs.current[key] = r; },
    onScroll: e => { offsets.current[key] = e.nativeEvent.contentOffset.y; },
    scrollEventThrottle: 32,
    onTouchEnd: () => setTimeout(reveal, 250), // a tap may have moved the focus to another field
    keyboardShouldPersistTaps: 'handled',
    showsVerticalScrollIndicator: false,
    contentContainerStyle: { paddingTop: 16, paddingHorizontal: 16, paddingBottom: kb ? 140 : 24 }, // room to lift the last field above the keyboard
  });
  const refresh = <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />;
  const onHelp = j => setSupport({ bookingId: j.id, bookingNumber: j.number, serviceName: j.service?.name });
  const toneColor = t => (t === 'success' ? colors.success : t === 'danger' ? colors.danger : colors.warning);

  return (
    // the top inset is on the frame, not the scrolled content, so cards never slide under the status bar
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: kb }}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />

      <View style={pane('home')}>
        <ScrollView {...scrollFor('home')} refreshControl={refresh}>
          <HomeTab J={J} past={past} wallet={wallet} partner={partner} goTab={goTab} />
          {!!loadError && (
            <View style={card}>
              <AppText style={{ color: colors.danger, fontSize: fs.secondary }}>{loadError}</AppText>
              <GhostButton title="Try again" onPress={load} />
            </View>
          )}
        </ScrollView>
      </View>

      <View style={pane('bookings')}>
        <ScrollView {...scrollFor('bookings')} refreshControl={refresh}>
          <AppText style={title}>Bookings</AppText>
          <BookingsTab J={J} past={past} pastError={pastError} onReload={loadPast} onHelp={onHelp} filter={filter} setFilter={setFilter} />
        </ScrollView>
      </View>

      <View style={pane('earnings')}>
        <ScrollView {...scrollFor('earnings')} refreshControl={refresh}>
          <AppText style={title}>Earnings</AppText>
          <EarningsSummary past={past} error={pastError} onReload={loadPast} />
          <WalletSection key={walletKey} />
        </ScrollView>
      </View>

      <View style={pane('profile')}>
        <ScrollView {...scrollFor('profile')} refreshControl={refresh}>
          <AppText style={title}>Profile</AppText>
          <View style={card}>
            <AppText style={{ color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold }} numberOfLines={1}>{partner?.name || 'Welcome'}</AppText>
            <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 }}>{`+91 ${partner?.phone || ''}`}</AppText>
            {partner?.ratingCount ? <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 }}>{`★ ${partner.rating} (${partner.ratingCount} rating${partner.ratingCount > 1 ? 's' : ''})`}</AppText> : null}
          </View>

          <OverlayRow style={card} />
          <BackgroundRunRow style={card} />

          <View style={card}>
            <TouchableOpacity activeOpacity={0.8} onPress={() => setServicesOpen(o => !o)} accessibilityRole="button" accessibilityState={{ expanded: servicesOpen }} accessibilityLabel="Services I give" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 }}>
              <Wrench color={colors.primary} size={18} />
              <View style={{ flex: 1 }}>
                <AppText style={h}>Services I give</AppText>
                <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2 }}>{`${picked.length} selected${servicesChanged ? ' · not saved yet' : ''}`}</AppText>
              </View>
              <ChevronDown color={colors.textSecondary} size={20} style={{ transform: [{ rotate: servicesOpen ? '180deg' : '0deg' }] }} />
            </TouchableOpacity>
            {servicesOpen && !cfg && !loadError && <ActivityIndicator color={colors.primary} style={{ marginTop: 16 }} />}
            {servicesOpen && (cfg?.categories || []).map(c => (
              <View key={c.id} style={{ marginTop: 12 }}>
                <AppText style={{ color: colors.text, fontWeight: fw.semibold, fontSize: fs.secondary, marginBottom: 6 }}>{c.name}</AppText>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {c.services.map(sv => <Chip key={sv.id} label={sv.name} on={picked.includes(sv.id)} onPress={() => toggle(sv.id)} />)}
                </View>
              </View>
            ))}
            {servicesChanged && <Button title="Save services" loadingTitle="Saving..." onPress={saveServices} loading={busy === 'services'} />}
          </View>

          <View style={card}>
            <AppText style={h}>My details</AppText>
            <Field label="Full name" value={details.name} onChangeText={t => setDetails(d => ({ ...d, name: t }))} maxLength={80} autoCapitalize="words" />
            <Field label="Address" value={details.address} onChangeText={t => setDetails(d => ({ ...d, address: t }))} maxLength={300} />
            <Field label="City" value={details.city} onChangeText={t => setDetails(d => ({ ...d, city: t }))} maxLength={100} autoCapitalize="words" />
            <AppText style={{ color: colors.textSecondary, fontSize: fs.meta, marginTop: 8 }}>{`Phone +91 ${partner?.phone || ''} (cannot be changed here)`}</AppText>
            {detailsChanged && <Button title="Save details" loadingTitle="Saving..." onPress={saveDetails} loading={busy === 'details'} />}
          </View>

          {(partner?.documents || []).length > 0 && (
            <View style={card}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><FileText color={colors.primary} size={18} /><AppText style={h}>My documents</AppText></View>
              {partner.documents.map(d => {
                const st = DOC_STATE[d.status] || DOC_STATE.pending;
                return (
                  <View key={d.key} style={{ marginTop: 10 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <AppText style={{ color: colors.text, fontSize: fs.secondary, flex: 1 }}>{d.label}</AppText>
                      <AppText style={{ color: d.uploaded ? toneColor(st.tone) : colors.danger, fontSize: fs.secondary, fontWeight: fw.semibold }}>{d.uploaded ? st.text : 'Not uploaded'}</AppText>
                    </View>
                    {d.status === 'rejected' && !!d.rejectionReason && <AppText style={{ color: colors.danger, fontSize: fs.meta, marginTop: 2 }}>{d.rejectionReason}</AppText>}
                  </View>
                );
              })}
              <AppText style={{ color: colors.textMuted, fontSize: fs.meta, marginTop: 10 }}>To change a document, contact support.</AppText>
            </View>
          )}

          <TouchableOpacity onPress={() => setSupport({})} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Help and support" style={rowCard}>
            <LifeBuoy color={colors.primary} size={22} />
            <View style={{ flex: 1 }}>
              <AppText style={h}>Help & support</AppText>
              <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2 }}>A job, a customer, payment or the app: ask the support team</AppText>
            </View>
            <ChevronRight color={colors.textSecondary} size={20} />
          </TouchableOpacity>

          <TouchableOpacity onPress={confirmSignOut} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Sign out" style={rowCard}>
            <LogOut color={colors.textSecondary} size={22} />
            <AppText style={[h, { flex: 1 }]}>Sign out</AppText>
          </TouchableOpacity>

          <GhostButton title="Close my account" onPress={closeAccount} disabled={!!busy} />
        </ScrollView>
      </View>

      {kb === 0 && <TabBar tabs={TABS} active={tab} onSelect={selectTab} badges={{ bookings: J.requests.length }} />}
      <OverlayPrompt what="a new job" />
      <SupportPanel visible={!!support} start={support} onClose={() => setSupport(null)} />
    </View>
  );
}
