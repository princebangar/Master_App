import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  ActivityIndicator,
  Text,
  ScrollView,
  StyleSheet,
  TextInput,
  Switch,
  Linking,
  Share,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bell,
  Tag,
  Package,
  Wallet as WalletIcon,
  Phone,
  Mail,
  Gift,
  Copy,
  ChevronRight,
  User as UserIcon,
  Info,
  Trash2,
  Palette,
  Camera,
  Image as ImageIcon,
  Users,
  Share2,
  Sparkles,
  Send,
  UserPlus,
  LifeBuoy,
  Search,
  X,
  Plus,
  Minus,
  MessageSquare,
  ClipboardList,
  Wrench,
  CalendarCheck,
} from 'lucide-react-native';
import { Reveal } from '../components/Premium';
import LinearGradient from 'react-native-linear-gradient';
import { launchImageLibrary, launchCamera } from 'react-native-image-picker';
import { ensureCameraPermission, CAMERA_DENIED } from '../utils/cameraPermission';
import { assetUrl } from '../api/mappers';
import NetImage from '../components/NetImage';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { useBottomSpace } from '../utils/safeArea';
import {
  getHelpContent,
  listInbox,
  clearInbox,
  markInboxRead,
  updateProfile,
  uploadProfileImage,
  getReferralDetails,
  removeProfileImage,
  startTopUp,
  verifyTopUp,
  paymentMethods,
} from '../api/commerce';
import { openRazorpay } from '../utils/payOnline';
import { useAsync } from '../hooks/useAsync';
import { formatINR } from '../utils/pricing';
import { cleanAmount } from '../utils/inputRules';
import Field from '../components/Field';
import Press from '../components/Pressable';
import { ScreenHeader, GoldButton, GuestPrompt } from '../components/Common';
import {
  Skeleton,
  EmptyState,
  ErrorState,
  useDialog,
  useToast,
  BottomSheet,
} from '../components/Kit';
import { useAuth } from '../navigation/AuthContext';
import { useWallet } from '../navigation/WalletContext';
import { AmountEntry, TrustNote } from '../components/WalletParts';
import { InboxSummary, InboxSkeleton, rememberInboxChips, FilterChips, NoticeCard, DayTitle, groupByDay, useFilterOptions } from '../components/NotificationParts';
import { useWalletEnabled } from '../navigation/AppConfigContext';
const makeKinds = colors => ({
  offer: { Icon: Tag, bg: colors.primaryLight, fg: colors.primary },
  order: { Icon: Package, bg: colors.primaryLight, fg: colors.primary },
  wallet: { Icon: WalletIcon, bg: colors.greenLight, fg: colors.green },
});
const KIND_LABEL = { order: 'Orders', offer: 'Offers', wallet: 'Wallet' };
const ago = iso => {
  const min = Math.max(
    0,
    Math.round((Date.now() - new Date(iso).getTime()) / 60000),
  );
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
  });
};
export function NotificationsScreen() {
  const { inset } = useBottomSpace();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const KIND = useMemo(() => makeKinds(colors), [colors]);
  const nav = useNavigation();
  const { user } = useAuth();
  const { confirm } = useDialog();
  const { show } = useToast();
  const inbox = useAsync(user ? 'inbox' : null, listInbox, { enabled: !!user });
  const walletOnInbox = useWalletEnabled();
  // wallet and cashback notices are not shown while the wallet is switched off
  const list = useMemo(() => (inbox.data || []).filter(n => walletOnInbox || n.kind !== 'wallet'), [inbox.data, walletOnInbox]);
  const clearing = useRef(false);
  const [filter, setFilter] = useState('all');
  const filters = useFilterOptions(list, KIND_LABEL);
  if (inbox.data) rememberInboxChips(filters.length > 2);
  // a filter whose notices were all cleared falls back to All
  const active = filters.some(f => f.key === filter) ? filter : 'all';
  const shown = useMemo(
    () => (active === 'all' ? list : list.filter(n => (KIND_LABEL[n.kind] ? n.kind : 'order') === active)),
    [list, active],
  );
  const unread = useMemo(() => list.filter(n => !n.read).length, [list]);
  // opening the inbox marks what is in it as read
  useEffect(() => {
    if (user && list.some(n => !n.read)) markInboxRead().catch(() => {});
  }, [user, list]);
  const clearAll = async () => {
    if (clearing.current) return;
    clearing.current = true;
    try {
      const ok = await confirm({
        title: 'Clear all notifications?',
        body: 'They will be removed from this list.',
        confirmLabel: 'Clear all',
        destructive: true,
      });
      if (!ok) return;
      await clearInbox();
      inbox.reload();
    } catch (e) {
      show(e?.message || 'Could not clear notifications', { tone: 'error' });
    } finally {
      clearing.current = false;
    }
  };
  // A notice about an order opens that order; a wallet notice opens the wallet. Others just stay a note.
  const openNotice = n => {
    const m = /^\/orders\/([0-9a-fA-F]{24})$/.exec(n.link || '');
    if (m) return () => nav.navigate('OrderTracking', { id: m[1], type: 'food' });
    if (n.link === '/wallet' && walletOnInbox) return () => nav.navigate('Wallet');
    return undefined;
  };
  if (!user) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Notifications" />
        <GuestPrompt
          title="Log in to see notifications"
          body="Updates about your orders, rides and offers show up here once you log in."
        />
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Notifications" />
      {inbox.loading && !inbox.data ? (
        <View style={{ padding: 16 }}>
          <InboxSkeleton />
        </View>
      ) : inbox.error && !inbox.data ? (
        <ErrorState
          title="Could not load notifications"
          body={inbox.error}
          onAction={inbox.reload}
        />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Bell}
          title="You're all caught up"
          body="Updates about your orders and offers will show up here."
          actionLabel="Back"
          onAction={() => nav.goBack()}
        />
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 16 + inset }}>
          <InboxSummary total={list.length} unread={unread} onClear={clearAll} />
          {filters.length > 2 ? <FilterChips options={filters} value={filter} onChange={setFilter} /> : null}
          {groupByDay(shown).map(g => (
            <View key={g.key}>
              <DayTitle text={g.key} />
              {g.items.map(n => (
                <NoticeCard
                  key={n.id}
                  n={{ ...n, when: ago(n.at) }}
                  kind={KIND[n.kind] ?? KIND.order}
                  label={KIND_LABEL[KIND[n.kind] ? n.kind : 'order']}
                  index={shown.indexOf(n)}
                  onPress={openNotice(n)}
                />
              ))}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
// always shown (the app stores require a way to ask for deletion); how to ask depends on whether the admin has given a support email
const deleteFaq = email => ({
  q: 'How do I delete my account?',
  a: `Account deletion is handled by our team, not inside the app. ${email ? `Email ${email} from the address on your profile with your mobile number` : 'Raise a support ticket from this page'}, and ask us to delete your account.`,
});
export function HelpScreen() {
  const nav = useNavigation();
  const { requireAuth } = useAuth();
  const { inset } = useBottomSpace();
  const s = useThemedStyles(makeHelpStyles);
  const { colors } = useTheme();
  const route = useRoute();
  const walletOn = useWalletEnabled();
  const help = useAsync('help:content', getHelpContent, { persist: true });
  const email = help.data?.email || '';
  const phone = help.data?.phone || '';
  const dial = phone.replace(/[^\d+]/g, '');
  const removal = deleteFaq(email);
  // with the wallet switched off, no help entry talks about it
  const all = [
    ...(help.data?.faqs || []).filter(f => walletOn || !/wallet/i.test(`${f.q} ${f.a}`)),
  ];
  if (!all.some(f => f.q === removal.q)) all.push(removal);
  // undefined = nothing tapped yet: the first question is open once the list has arrived
  const [tapped, setOpen] = useState(
    route.params?.focus === 'delete' ? removal.q : undefined,
  );
  const open = tapped !== undefined ? tapped : help.data ? all[0].q : null;
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? all.filter(f => f.q.toLowerCase().includes(needle) || f.a.toLowerCase().includes(needle))
    : all;
  return (
    <View style={s.page}>
      <ScreenHeader title="Help & Support" />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset }}
      >
        <LinearGradient
          colors={colors.primaryGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={s.hero}
        >
          <View style={s.heroDisc} />
          <View style={s.heroIcon}>
            <LifeBuoy size={24} color={colors.onPrimary} />
          </View>
          <Text style={s.heroTitle}>How can we help you?</Text>
          <Text style={s.heroBody}>Find a quick answer below, or reach our team directly.</Text>
          <View style={s.search}>
            <Search size={18} color={colors.muted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search help topics"
              placeholderTextColor={colors.muted}
              selectionColor={colors.primary}
              accessibilityLabel="Search help topics"
              returnKeyType="search"
              style={s.searchInput}
            />
            {query ? (
              <Press onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel="Clear search" style={s.clear}>
                <X size={16} color={colors.textSecondary} />
              </Press>
            ) : null}
          </View>
        </LinearGradient>

        {dial || email ? (
          <View style={s.contactRow}>
            {dial ? (
              <Press
                style={s.contact}
                accessibilityRole="button"
                accessibilityLabel={`Call us on ${phone}`}
                onPress={() => Linking.openURL(`tel:${dial}`).catch(() => {})}
              >
                <View style={[s.contactIcon, { backgroundColor: colors.greenLight }]}>
                  <Phone size={20} color={colors.green} />
                </View>
                <Text style={s.contactTitle}>Call us</Text>
                <Text style={s.contactSub}>{phone}</Text>
              </Press>
            ) : null}
            {email ? (
              <Press
                style={s.contact}
                accessibilityRole="button"
                accessibilityLabel={`Email ${email}`}
                onPress={() => Linking.openURL(`mailto:${email}`).catch(() => {})}
              >
                <View style={[s.contactIcon, { backgroundColor: colors.blueBright + '1F' }]}>
                  <Mail size={20} color={colors.blueBright} />
                </View>
                <Text style={s.contactTitle}>Email us</Text>
                <Text style={s.contactSub} numberOfLines={1}>{email}</Text>
              </Press>
            ) : null}
          </View>
        ) : null}

        <View style={[s.contactRow, dial || email ? { marginTop: 12 } : null]}>
          <Press style={s.contact} accessibilityRole="button" accessibilityLabel="Raise a support ticket" onPress={() => requireAuth(() => nav.navigate('NewTicket'))}>
            <View style={[s.contactIcon, { backgroundColor: colors.primaryLight }]}>
              <MessageSquare size={20} color={colors.primary} />
            </View>
            <Text style={s.contactTitle}>Raise a ticket</Text>
            <Text style={s.contactSub}>Order or app issue</Text>
          </Press>
          <Press style={s.contact} accessibilityRole="button" accessibilityLabel="My support tickets" onPress={() => requireAuth(() => nav.navigate('MyTickets'))}>
            <View style={[s.contactIcon, { backgroundColor: colors.greenLight }]}>
              <ClipboardList size={20} color={colors.green} />
            </View>
            <Text style={s.contactTitle}>My tickets</Text>
            <Text style={s.contactSub}>Status and replies</Text>
          </Press>
        </View>

        <View style={[s.contactRow, { marginTop: 12 }]}>
          <Press style={s.contact} accessibilityRole="button" accessibilityLabel="Help with rides, parcels and rentals" onPress={() => requireAuth(() => nav.navigate('TaxiTickets'))}>
            <View style={[s.contactIcon, { backgroundColor: colors.primaryLight }]}>
              <LifeBuoy size={20} color={colors.primary} />
            </View>
            <Text style={s.contactTitle}>Rides & rentals</Text>
            <Text style={s.contactSub}>Ride, parcel or rental help</Text>
          </Press>
          <Press style={s.contact} accessibilityRole="button" accessibilityLabel="Ask for a rental quote" onPress={() => nav.navigate('RentalQuote')}>
            <View style={[s.contactIcon, { backgroundColor: colors.greenLight }]}>
              <ClipboardList size={20} color={colors.green} />
            </View>
            <Text style={s.contactTitle}>Rental quote</Text>
            <Text style={s.contactSub}>Longer or special rental</Text>
          </Press>
        </View>

        <View style={[s.contactRow, { marginTop: 12 }]}>
          <Press style={s.contact} accessibilityRole="button" accessibilityLabel="Help with home services" onPress={() => requireAuth(() => nav.navigate('ServiceTickets'))}>
            <View style={[s.contactIcon, { backgroundColor: colors.primaryLight }]}>
              <Wrench size={20} color={colors.primary} />
            </View>
            <Text style={s.contactTitle}>Home services</Text>
            <Text style={s.contactSub}>Booking, refund or pro help</Text>
          </Press>
          <Press style={s.contact} accessibilityRole="button" accessibilityLabel="My home-service bookings" onPress={() => requireAuth(() => nav.navigate('ServiceBookings'))}>
            <View style={[s.contactIcon, { backgroundColor: colors.greenLight }]}>
              <CalendarCheck size={20} color={colors.green} />
            </View>
            <Text style={s.contactTitle}>Service bookings</Text>
            <Text style={s.contactSub}>Pick one to get help</Text>
          </Press>
        </View>

        <Text style={s.section}>{needle ? `Results (${shown.length})` : 'Frequently asked'}</Text>
        {help.loading && !help.data ? (
          <Skeleton height={56} rounded={radius.lg} style={s.faqWait} />
        ) : help.error && !help.data ? (
          <ErrorState compact title="Could not load the questions" body={help.error} onAction={help.reload} />
        ) : null}
        {shown.length === 0 ? (
          <View style={s.noMatch}>
            <Search size={22} color={colors.muted} />
            <Text style={s.contactTitle}>Nothing matches "{query.trim()}"</Text>
            <Text style={s.contactSub}>{email ? `Try another word, or write to us at ${email}.` : 'Try another word, or raise a ticket above.'}</Text>
          </View>
        ) : (
          <View style={s.faqBox}>
            {shown.map((f, i) => {
              const on = open === f.q;
              return (
                <View key={f.q} style={i > 0 && s.faqDivider}>
                  <Press
                    onPress={() => setOpen(on ? null : f.q)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: on }}
                    style={s.faqHead}
                  >
                    <Text style={[s.faqQ, on && { color: colors.primary }]}>{f.q}</Text>
                    <View style={[s.faqToggle, on && { backgroundColor: colors.primary }]}>
                      {on ? (
                        <Minus size={14} color={colors.onPrimary} strokeWidth={3} />
                      ) : (
                        <Plus size={14} color={colors.textSecondary} strokeWidth={3} />
                      )}
                    </View>
                  </Press>
                  {on ? <Text style={s.faqA}>{f.a}</Text> : null}
                </View>
              );
            })}
          </View>
        )}
        <Text style={s.foot}>{email ? `Still stuck? Write to ${email} and include your order number.` : 'Still stuck? Raise a ticket and include your order number.'}</Text>
      </ScrollView>
    </View>
  );
}
const makeHelpStyles = colors => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  hero: { borderRadius: radius.xl, padding: 20, overflow: 'hidden' },
  heroDisc: {
    position: 'absolute',
    right: -40,
    top: -40,
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: colors.onDarkSoft,
  },
  heroIcon: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.onDarkSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: { fontSize: 22, fontWeight: '800', color: colors.onPrimary, marginTop: 16, lineHeight: 28 },
  heroBody: { fontSize: 14, color: colors.onPrimary, opacity: 0.9, marginTop: 4, lineHeight: 20 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: 16,
    marginTop: 20,
  },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  clear: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  contactRow: { flexDirection: 'row', gap: 12, marginTop: 16 },
  contact: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.borderLight,
    ...shadow,
  },
  contactIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  contactTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  contactSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 17 },
  section: { fontSize: 13, fontWeight: '700', color: colors.muted, letterSpacing: 0.8, textTransform: 'uppercase', marginTop: 28, marginBottom: 12 },
  faqBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderLight,
    overflow: 'hidden',
    ...shadow,
  },
  faqDivider: { borderTopWidth: 1, borderTopColor: colors.borderLight },
  faqWait: { marginBottom: 12 },
  faqHead: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 16, minHeight: 56 },
  faqQ: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text, lineHeight: 21 },
  faqToggle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.chipBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  faqA: { fontSize: 14, color: colors.textSecondary, lineHeight: 22, paddingHorizontal: 16, paddingBottom: 18 },
  noMatch: {
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 24,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  foot: { fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 20, lineHeight: 18 },
});
export function EditProfileScreen() {
  const { inset } = useBottomSpace();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { user, updateUser } = useAuth();
  const [name, setName] = useState(user?.name ?? '');
  const { show } = useToast();
  const [email, setEmail] = useState(user?.email ?? '');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoRef = useRef(false);
  const photo = user?.profileImage ? assetUrl(user.profileImage) : '';
  const initial = (user?.name || user?.phone || 'U').slice(0, 1).toUpperCase();
  // pick a picture from the gallery and upload it at once; the picture shows on Profile as soon as the server has it
  const [chooser, setChooser] = useState(false);
  const changePhoto = async source => {
    setChooser(false);
    if (photoRef.current) return;
    photoRef.current = true;
    try {
      // the picker is another screen: let the sheet finish closing first, or Android can refuse to open it
      await new Promise(done => setTimeout(done, 400));
      const opts = { mediaType: 'photo', selectionLimit: 1, quality: 0.85, maxWidth: 1024, maxHeight: 1024, saveToPhotos: false };
      if (source === 'camera' && !(await ensureCameraPermission())) {
        setErr(CAMERA_DENIED);
        return;
      }
      const r = source === 'camera' ? await launchCamera({ ...opts, cameraType: 'front' }) : await launchImageLibrary(opts);
      if (r?.errorCode === 'camera_unavailable') {
        setErr('No camera is available on this phone.');
        return;
      }
      if (r?.errorCode === 'permission') {
        setErr('Allow the camera in your phone settings to take a photo.');
        return;
      }
      if (r?.errorCode) {
        setErr(r.errorMessage || `Could not open the ${source === 'camera' ? 'camera' : 'gallery'} (${r.errorCode}).`);
        return;
      }
      const file = r?.assets?.[0];
      if (r?.didCancel || !file?.uri) return;
      if (file.fileSize && file.fileSize > 5 * 1024 * 1024) {
        setErr('This picture is too big. Choose one under 5 MB.');
        return;
      }
      setErr('');
      setPhotoBusy(true);
      const url = await uploadProfileImage(file);
      updateUser({ profileImage: url });
      show('Photo updated', { tone: 'success' });
    } catch (e) {
      setErr(e?.message || 'Could not update your photo. Please try again.');
    } finally {
      photoRef.current = false;
      setPhotoBusy(false);
    }
  };
  const dropPhoto = async () => {
    if (photoRef.current) return;
    photoRef.current = true;
    setPhotoBusy(true);
    try {
      await removeProfileImage();
      updateUser({ profileImage: '' });
      show('Photo removed', { tone: 'success' });
    } catch (e) {
      setErr(e?.message || 'Could not remove your photo.');
    } finally {
      photoRef.current = false;
      setPhotoBusy(false);
    }
  };
  const save = async () => {
    if (savingRef.current) return;
    if (!name.trim()) return setErr('Enter your name');
    if (email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim()))
      return setErr('Enter a valid email, like name@example.com');
    savingRef.current = true;
    setSaving(true);
    setErr('');
    try {
      await updateProfile({ name: name.trim(), email: email.trim() });
      updateUser({ name: name.trim(), email: email.trim() });
      show('Profile saved', { tone: 'success' });
      nav.goBack();
    } catch (e) {
      setErr(e?.message || 'Could not save your profile');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Edit profile" />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: 16 + inset }}
      >
        <View style={s.photoWrap}>
          <Press onPress={() => setChooser(true)} disabled={photoBusy} accessibilityRole="button" accessibilityLabel="Change profile photo" style={s.photoBtn}>
            {photo ? (
              <NetImage uri={photo} style={s.photoImg} />
            ) : (
              <View style={[s.photoImg, { backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={s.photoInitial}>{initial}</Text>
              </View>
            )}
            {photoBusy ? (
              <View style={s.photoBusy}>
                <ActivityIndicator color="#FFFFFF" />
              </View>
            ) : null}
            <View style={s.photoBadge}>
              <Camera size={16} color={colors.onPrimary} />
            </View>
          </Press>
          <Press onPress={() => setChooser(true)} disabled={photoBusy} accessibilityRole="button" style={s.photoLink}>
            <Text style={s.photoLinkText}>{photo ? 'Change photo' : 'Add a photo'}</Text>
          </Press>
          {photo ? (
            <Press onPress={dropPhoto} disabled={photoBusy} accessibilityRole="button" accessibilityLabel="Remove photo" style={s.photoLink}>
              <Text style={[s.photoLinkText, { color: colors.danger }]}>Remove photo</Text>
            </Press>
          ) : null}
        </View>
        <Field
          label="Full name"
          required
          value={name}
          onChangeText={v => {
            setName(v);
            setErr('');
          }}
          maxLength={60}
          autoCapitalize="words"
        />
        <Field label="Mobile number" value={user?.phone ?? ''} prefix="+91" editable={false} />
        <Field
          label="Email (optional)"
          value={email}
          onChangeText={v => {
            setEmail(v);
            setErr('');
          }}
          maxLength={100}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
        />
        {!!err && <Text style={s.formErr}>{err}</Text>}
        <GoldButton
          title={saving ? 'Saving...' : 'Save'}
          onPress={save}
          disabled={saving}
          style={{ marginTop: 24 }}
        />
      </ScrollView>
      <BottomSheet visible={chooser} onClose={() => setChooser(false)} title="Profile photo">
        <Press onPress={() => changePhoto('camera')} accessibilityRole="button" accessibilityLabel="Take a photo with the camera" style={s.srcRow}>
          <View style={[s.srcIcon, { backgroundColor: colors.primaryLight }]}>
            <Camera size={22} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.srcTitle}>Camera</Text>
            <Text style={s.srcSub}>Take a new photo</Text>
          </View>
        </Press>
        <Press onPress={() => changePhoto('gallery')} accessibilityRole="button" accessibilityLabel="Choose from the gallery" style={s.srcRow}>
          <View style={[s.srcIcon, { backgroundColor: colors.primaryLight }]}>
            <ImageIcon size={22} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.srcTitle}>Gallery</Text>
            <Text style={s.srcSub}>Choose from your photos</Text>
          </View>
        </Press>
      </BottomSheet>
    </View>
  );
}
const AMOUNTS = [100, 250, 500, 1000, 2000, 5000];
const MIN_TOPUP = 10;
const MAX_TOPUP = 50000;
export function AddMoneyScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { show } = useToast();
  const { user } = useAuth();
  const { balance, reload } = useWallet();
  const walletOn = useWalletEnabled();
  const [amount, setAmount] = useState('500');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  // online top-up needs the gateway switched on by the admin
  const methods = useAsync(user ? 'pm:food' : null, () => paymentMethods('food'), {
    enabled: !!user,
  });
  const online = (methods.data || []).includes('razorpay');
  const value = Number(amount) || 0;
  let problem = null;
  if (!amount) problem = 'Enter an amount to add';
  else if (value < MIN_TOPUP) problem = `The minimum is ${formatINR(MIN_TOPUP)}`;
  else if (value > MAX_TOPUP)
    problem = `The maximum is ${formatINR(MAX_TOPUP)} at a time`;
  const add = async () => {
    if (problem || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const pay = await startTopUp(value);
      const r = await openRazorpay(pay, user, 'Add money to wallet');
      await verifyTopUp({
        razorpayOrderId: r.razorpay_order_id,
        razorpayPaymentId: r.razorpay_payment_id,
        razorpaySignature: r.razorpay_signature,
      });
      await reload();
      show(`${formatINR(value)} added to your wallet`, { tone: 'success' });
      nav.goBack();
    } catch (e) {
      setError(e?.message || 'Payment could not be completed');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  if (!walletOn) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Add money" />
        <EmptyState icon={WalletIcon} title="Not available" body="Adding money is not available right now." actionLabel="Go back" onAction={() => nav.goBack()} />
      </View>
    );
  }
  if (!user) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Add money" />
        <GuestPrompt
          title="Log in to add money"
          body="Your wallet belongs to your account."
        />
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Add money" />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16 }}
      >
        <LinearGradient colors={[colors.navy, colors.primaryDark || colors.primary]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.balance}>
          <View style={s.balanceGlow} />
          <View style={{ flex: 1 }}>
            <Text style={s.balanceLabel}>Current balance</Text>
            <Text style={s.balanceValue} numberOfLines={1} adjustsFontSizeToFit>{formatINR(balance)}</Text>
          </View>
          <View style={s.balanceIcon}>
            <WalletIcon size={22} color={colors.onPrimary} />
          </View>
        </LinearGradient>
        {methods.loading && !methods.data ? (
          <View style={{ marginTop: 18 }}>
            <Skeleton height={120} rounded={radius.md} />
          </View>
        ) : methods.error && !methods.data ? (
          <ErrorState
            compact
            title="Could not check payment options"
            body={methods.error}
            onAction={methods.reload}
          />
        ) : !online ? (
          <EmptyState
            compact
            icon={WalletIcon}
            title="Adding money is not available right now"
            body="Online payments are switched off at the moment. Please try again later."
          />
        ) : (
          <>
            <AmountEntry
              value={amount}
              onChange={v => {
                setAmount(cleanAmount(v, String(MAX_TOPUP).length));
                setError('');
              }}
              amounts={AMOUNTS}
              disabled={busy}
              problem={problem}
              formatChip={a => `+₹${a}`}
            />
            <TrustNote text="You pay securely with UPI, card or net banking through Razorpay." />
          </>
        )}
        {!!error && <Text style={s.formErr}>{error}</Text>}
      </ScrollView>
      {online ? (
        <View style={[s.footer, { paddingBottom: insets.bottom + 12 }]}>
          <GoldButton
            title={
              busy
                ? 'Processing...'
                : problem
                ? 'Add money'
                : `Add ${formatINR(value)}`
            }
            disabled={busy || !!problem}
            onPress={add}
          />
        </View>
      ) : null}
    </View>
  );
}
const STATUS = {
  credited: { label: 'Reward added', tone: 'success' },
  pending: { label: 'Pending', tone: 'gold' },
  rejected: { label: 'Not eligible', tone: 'danger' },
};

export function ReferScreen() {
  const { inset } = useBottomSpace();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { user } = useAuth();
  const details = useAsync(user ? `referrals:${user.id || user.phone}` : null, getReferralDetails, { enabled: !!user });
  const d = details.data;
  const code = d?.code || user?.referralCode || '';
  const reward = d?.reward || 0; // you get
  const friendReward = d?.friendReward || 0; // your friend gets
  const share = () =>
    Share.share({
      message: `Join me on SuperApp: food, rides and grocery in one app.${friendReward ? ` Sign up with my invite code ${code} and get ₹${friendReward} in your wallet.` : reward ? ` Sign up with my invite code ${code}.` : ` My invite code is ${code}.`}`,
    });
  if (!user) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Refer & Earn" />
        <GuestPrompt title="Log in to invite friends" body="Your invite code is created from your account once you log in." />
      </View>
    );
  }
  const steps = [
    { Icon: Send, title: 'Share your code', sub: 'Send it to friends on WhatsApp, SMS or anywhere.' },
    { Icon: UserPlus, title: friendReward ? `Friend gets ₹${friendReward}` : 'Friend signs up', sub: friendReward ? 'They sign up with your code and ₹' + friendReward + ' lands in their wallet.' : 'They create an account with your code.' },
    { Icon: WalletIcon, title: reward ? `You get ₹${reward}` : 'You get rewarded', sub: 'Your reward lands in your Aodo wallet.' },
  ];
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Refer & Earn" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, paddingBottom: 110 + inset }}>
        {details.error && !d ? (
          <View style={s.rEmpty}>
            <Text style={s.rEmptyText}>{details.error}</Text>
            <Press onPress={details.reload} accessibilityRole="button" style={s.rRetry}>
              <Text style={s.rCodeBtnText}>Try again</Text>
            </Press>
          </View>
        ) : null}
        <Reveal index={0}>
          <LinearGradient colors={colors.primaryGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.rHero}>
            <View style={[s.rRing, { width: 260, height: 260, top: -90 }]} />
            <View style={[s.rRing, { width: 180, height: 180, top: -50 }]} />
            <View style={s.rIconWrap}>
              <Gift size={34} color={colors.onPrimary} />
            </View>
            <View style={s.rPill}>
              <Sparkles size={12} color={colors.onPrimary} />
              <Text style={s.rPillText}>REFER & EARN</Text>
            </View>
            <Text style={s.rTitle}>{reward ? `Earn ₹${reward}` : friendReward ? `Gift ₹${friendReward}` : 'Invite friends'}</Text>
            <Text style={s.rTitleSub}>
              {reward && friendReward ? `and your friend gets ₹${friendReward}` : reward ? 'for every friend who joins' : friendReward ? 'to every friend you invite' : 'and share Aodo'}
            </Text>
            <Text style={s.rSub}>
              {reward || friendReward
                ? `${reward ? `You get ₹${reward}` : ''}${reward && friendReward ? ' and your friend gets ' : friendReward ? 'Your friend gets ' : ''}${friendReward ? `₹${friendReward}` : ''} in the wallet when they sign up with your code.`
                : 'Share your code so friends can join you.'}
            </Text>
            <View style={s.rGlass}>
              <View style={s.rGlassCell}>
                <Text style={s.rGlassVal}>{d ? d.count : '-'}</Text>
                <Text style={s.rGlassLab}>Friends joined</Text>
              </View>
              <View style={s.rGlassLine} />
              <View style={s.rGlassCell}>
                <Text style={s.rGlassVal}>{d ? `₹${d.earned}` : '-'}</Text>
                <Text style={s.rGlassLab}>You earned</Text>
              </View>
            </View>
          </LinearGradient>
        </Reveal>

        <Reveal index={1}>
          <View style={s.rTicket}>
            {code ? (
              <>
                <Text style={s.rCodeLabel}>YOUR INVITE CODE</Text>
                <Text style={s.rCodeText} numberOfLines={1} adjustsFontSizeToFit>{code}</Text>
                <View style={s.rTear}>
                  <View style={[s.rNotch, { left: -12 }]} />
                  <View style={s.rTearLine} />
                  <View style={[s.rNotch, { right: -12 }]} />
                </View>
                <Press feel onPress={share} accessibilityRole="button" accessibilityLabel="Share your invite code" style={s.rShareBtn}>
                  <Share2 size={18} color={colors.onPrimary} />
                  <Text style={s.rShareText}>Share code</Text>
                </Press>
              </>
            ) : (
              <Text style={[s.muted, { textAlign: 'center' }]}>
                {details.loading ? 'Getting your code...' : 'Your invite code is not ready yet. Try again later.'}
              </Text>
            )}
          </View>
        </Reveal>

        <Reveal index={3}>
          <Text style={s.rHead}>How it works</Text>
          <View style={s.rSteps}>
            {steps.map((st, i) => (
              <View key={st.title} style={s.rStep}>
                <View style={s.rStepRail}>
                  <View style={[s.rStepDot, { backgroundColor: colors.primaryLight }]}>
                    <st.Icon size={18} color={colors.primary} />
                  </View>
                  {i < steps.length - 1 ? <View style={[s.rStepLine, { backgroundColor: colors.border }]} /> : null}
                </View>
                <View style={{ flex: 1, paddingBottom: i < steps.length - 1 ? 18 : 0 }}>
                  <Text style={s.rStepTitle}>{st.title}</Text>
                  <Text style={s.rStepSub}>{st.sub}</Text>
                </View>
              </View>
            ))}
          </View>
        </Reveal>

        <Reveal index={4}>
          <Text style={s.rHead}>Your invited friends</Text>
          {details.loading && !d ? (
            <Text style={s.muted}>Loading...</Text>
          ) : d && d.friends.length ? (
            <View style={s.rList}>
              {d.friends.map((f, i) => {
                const st = STATUS[f.status] || STATUS.pending;
                const tone = colors[st.tone] || colors.muted;
                return (
                  <View key={f.id} style={[s.rFriend, i > 0 && { borderTopWidth: 1, borderTopColor: colors.borderLight }]}>
                    {f.photo ? (
                      <NetImage uri={assetUrl(f.photo)} style={s.rAvatar} />
                    ) : (
                      <View style={[s.rAvatar, { backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }]}>
                        <Text style={[s.rAvatarText, { color: colors.primary }]}>{(f.name || 'F').slice(0, 1).toUpperCase()}</Text>
                      </View>
                    )}
                    <View style={{ flex: 1, marginLeft: 12 }}>
                      <Text style={s.name} numberOfLines={1}>{f.name}</Text>
                      {f.phone ? <Text style={s.muted}>{f.phone}</Text> : null}
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <View style={[s.rChip, { backgroundColor: `${tone}1F` }]}>
                        <Text style={[s.rChipText, { color: tone }]}>{st.label}</Text>
                      </View>
                      {f.earned ? <Text style={s.rEarned}>+₹{f.earned}</Text> : null}
                    </View>
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={s.rEmpty}>
              <Users size={28} color={colors.muted} />
              <Text style={s.rEmptyText}>No one has joined with your code yet. Share it to get started.</Text>
            </View>
          )}
        </Reveal>
      </ScrollView>

      {code ? (
        <View style={[s.rFooter, { paddingBottom: 12 + inset }]}>
          <GoldButton title="Invite friends" onPress={share} />
        </View>
      ) : null}
    </View>
  );
}
const makeStyles = colors => StyleSheet.create({
  rHero: { alignItems: 'center', padding: 20, paddingTop: 28, borderRadius: radius.xl, overflow: 'hidden' },
  rRing: { position: 'absolute', alignSelf: 'center', borderRadius: 999, borderWidth: 1.5, borderColor: colors.onDarkSoft },
  rPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, minHeight: 26, borderRadius: radius.pill, backgroundColor: colors.onDarkSoft, marginTop: 14 },
  rPillText: { fontSize: 10, fontWeight: '700', letterSpacing: 1.2, color: colors.onPrimary },
  rTitle: { fontSize: 36, fontWeight: '800', color: colors.onPrimary, marginTop: 12, lineHeight: 42, letterSpacing: -0.5 },
  rTitleSub: { fontSize: 16, fontWeight: '600', color: colors.onPrimary, marginTop: 2 },
  rSub: { fontSize: 13, color: colors.onPrimary, opacity: 0.9, marginTop: 10, lineHeight: 19, textAlign: 'center', maxWidth: 280 },
  rIconWrap: { width: 72, height: 72, borderRadius: 24, backgroundColor: colors.onDarkSoft, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '8deg' }] },
  rGlass: { flexDirection: 'row', alignSelf: 'stretch', alignItems: 'center', marginTop: 22, paddingVertical: 14, borderRadius: radius.lg, backgroundColor: colors.onDarkSoft },
  rGlassCell: { flex: 1, alignItems: 'center' },
  rGlassVal: { fontSize: 22, fontWeight: '800', color: colors.onPrimary },
  rGlassLab: { fontSize: 12, color: colors.onPrimary, opacity: 0.9, marginTop: 2 },
  rGlassLine: { width: 1, height: 32, backgroundColor: colors.onDarkSoft },
  rTicket: { marginTop: 16, padding: 20, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight, alignItems: 'stretch', ...shadow },
  rCodeLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 1.2, color: colors.textSecondary, textAlign: 'center' },
  rCodeText: { fontSize: 32, fontWeight: '800', letterSpacing: 6, color: colors.text, marginTop: 8, textAlign: 'center' },
  rTear: { height: 24, justifyContent: 'center', marginVertical: 12 },
  rTearLine: { borderTopWidth: 1.5, borderStyle: 'dashed', borderColor: colors.border },
  rNotch: { position: 'absolute', width: 24, height: 24, borderRadius: 12, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.borderLight },
  rShareBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, borderRadius: radius.pill, backgroundColor: colors.primary },
  rShareText: { fontSize: 15, fontWeight: '700', color: colors.onPrimary },
  rRetry: { minHeight: 44, paddingHorizontal: 20, borderRadius: radius.pill, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  rCodeBtnText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  rHead: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 28, marginBottom: 12 },
  rSteps: { padding: 16, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight },
  rStep: { flexDirection: 'row', gap: 14 },
  rStepRail: { alignItems: 'center' },
  rStepDot: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  rStepLine: { width: 2, flex: 1, marginVertical: 4, borderRadius: 1 },
  rStepTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  rStepSub: { fontSize: 12, color: colors.textSecondary, marginTop: 3, lineHeight: 17 },
  rList: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight, overflow: 'hidden' },
  rFriend: { flexDirection: 'row', alignItems: 'center', padding: 14 },
  rAvatar: { width: 44, height: 44, borderRadius: 22 },
  rAvatarText: { fontSize: 18, fontWeight: '700' },
  rChip: { paddingHorizontal: 10, minHeight: 26, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  rChipText: { fontSize: 11, fontWeight: '700' },
  rEarned: { fontSize: 13, fontWeight: '700', color: colors.green, marginTop: 4 },
  rEmpty: { alignItems: 'center', gap: 10, padding: 24, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight },
  rEmptyText: { fontSize: 13, color: colors.textSecondary, textAlign: 'center', lineHeight: 19 },
  rFooter: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.borderLight },
  srcRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 },
  srcIcon: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  srcTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  srcSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  photoWrap: { alignItems: 'center', marginBottom: 8 },
  photoBtn: { width: 104, height: 104 },
  photoImg: { width: 104, height: 104, borderRadius: 52 },
  photoInitial: { fontSize: 40, fontWeight: '700', color: colors.onPrimary },
  photoBusy: { ...StyleSheet.absoluteFill, borderRadius: 52, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  photoBadge: { position: 'absolute', right: 0, bottom: 0, width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary, borderWidth: 3, borderColor: colors.bg },
  photoLink: { minHeight: 44, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  photoLinkText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  h: { fontSize: 18, fontWeight: '600', color: colors.text, marginTop: 12 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text },
  muted: { fontSize: 12, color: colors.muted, marginTop: 2 },
  link: { color: colors.primary, fontWeight: '600', fontSize: 13 },
  formErr: { color: colors.danger, fontSize: 12, marginTop: 10 },
  empty: { alignItems: 'center', paddingVertical: 80 },
  card: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    marginTop: 10,
    ...shadow,
  },
  round: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contact: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 16,
    gap: 4,
    ...shadow,
  },
  faqBox: { backgroundColor: colors.surface, borderRadius: radius.md, ...shadow },
  faqHead: { flexDirection: 'row', alignItems: 'center', padding: 14 },
  answer: {
    fontSize: 13,
    color: colors.muted,
    lineHeight: 19,
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  lbl: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.muted,
    marginTop: 16,
    marginBottom: 6,
  },
  input: {
    height: 48,
    backgroundColor: colors.inputBg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    fontSize: 14,
    color: colors.text,
  },
  menuRow2: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 16,
    ...shadow,
  },
  toggleRow: { flexDirection: 'row', alignItems: 'center', padding: 14 },
  logout: {
    height: 50,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 24,
  },
  delete: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 44,
    marginTop: 8,
  },
  balance: {
    borderRadius: radius.lg,
    padding: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  balanceGlow: { position: 'absolute', width: 160, height: 160, borderRadius: 80, backgroundColor: 'rgba(255,255,255,0.08)', top: -60, right: -40 },
  balanceLabel: { color: 'rgba(255,255,255,0.72)', fontSize: 13 },
  balanceValue: { color: colors.onPrimary, fontSize: 30, fontWeight: '800', letterSpacing: -0.5, marginTop: 2 },
  balanceIcon: { width: 44, height: 44, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' },
  amountInput: {
    height: 60,
    backgroundColor: colors.inputBg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 16,
    fontSize: 26,
    fontWeight: '700',
    color: colors.text,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chip: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.blueBright, borderColor: colors.blueBright },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
  footer: { paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.borderLight },
  referHero: {
    backgroundColor: colors.gold + '1A',
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.gold + '66',
    alignItems: 'center',
    padding: 24,
  },
  referTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: colors.text,
    marginTop: 10,
    marginBottom: 6,
  },
  codeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.blueBright,
    paddingHorizontal: 18,
    paddingVertical: 12,
    marginTop: 18,
  },
  codeText: { fontSize: 20, fontWeight: '700', letterSpacing: 2, color: colors.text },
});
