import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Platform, ScrollView, StatusBar, TouchableOpacity, View } from 'react-native';
import useKeyboardHeight from '../../utils/useKeyboardHeight';
import AppText from '../../components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, CheckCircle2, CircleAlert, WifiOff } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { fetchApplicantDocuments, sendApplicantDocuments } from '../../api/auth';
import { submitApplication, uploadFile } from '../../api/grocery';
import DocumentsForm from '../../components/DocumentsForm';
import { BUILTIN_DOCS, usePartnerDocs } from '../../api/partnerDocs';
import { useAuthStyles } from './ui';
import { fs, lh, fw } from '../../theme/typography';

const TEXT = ['panNumber', 'nameOnPan', 'gstNumber', 'gstLegalName', 'fssaiNumber', 'fssaiExpiry'];
const ALL = ['pan', 'gst', 'fssai'];
const LABEL = { pan: 'PAN card', gst: 'GST certificate', fssai: 'FSSAI licence' };
const join = list => list.join(list.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ' and $1');

/**
 * BEFORE sign-in: an applicant the admin turned down cannot sign in (they are not approved), so this is where they see why and send the documents
 * again. It opens right after the one-time code, from "Not approved yet". The admin checks each document on its own, so ONLY the document(s) that were
 * turned down open here, each with its own reason; the documents the admin accepted are not shown to be changed and are left as they are.
 * (When an application was turned down as a whole, with no document named, every document is shown.)
 * It needs no session: it uses the short-lived token the code gave. A restaurant sends the form in one request; a grocery store uploads each new
 * photo, then sends the application.
 *   grocery      true for a store
 *   token        the onboarding token from the code step
 *   application  (store only) what the store application already holds
 *   onSent       called with the application name once it is back in review
 */
export default function ResubmitDocumentsScreen({ grocery = false, token, application, onBack, onSent }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useAuthStyles();
  const kb = useKeyboardHeight(); // the keyboard overlays the screen (edge to edge): lift the form by its height so the last fields stay visible
  const noun = grocery ? 'store' : 'restaurant';
  const docs = usePartnerDocs(grocery ? 'qc' : 'food'); // the admin's list: how each added document is asked (number, expiry)
  const [state, setState] = useState(grocery ? 'ready' : 'loading'); // loading | ready | error
  const [data, setData] = useState(grocery ? application || {} : null);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    try {
      const d = await fetchApplicantDocuments(token);
      if (!alive.current) return;
      setData(d);
      setState('ready');
    } catch (e) {
      if (!alive.current) return;
      setError(e?.message || 'Could not load your application.');
      setState('error');
    }
  }, [token]);
  useEffect(() => { if (!grocery) load(); }, [grocery, load]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => sub.remove();
  }, [onBack]);

  // A restaurant's answer keeps its fields under `values`; a store's application keeps them flat.
  const v = grocery ? data || {} : data?.values || {};
  const checks = (grocery ? data?.documentChecks : data?.groups) || {};
  // A shop that sells no food has no FSSAI licence to send again.
  const noFood = grocery && !!data?.storeType && !['grocery', 'kirana', 'supermarket'].includes(data.storeType);
  const explicit = !!data?.explicit;
  // when the admin named documents, only those open (it may be none of PAN/GST/FSSAI: an added document alone)
  const toFix = (explicit ? data?.toFix || [] : data?.toFix?.length ? data.toFix : ALL).filter(g => ALL.includes(g) && !(noFood && g === 'fssai'));
  // the documents the admin added to the sign-up list: the turned-down ones (or, with nothing named, every one on the list)
  const onFile = data?.extraDocuments || [];
  const extraKeys = explicit
    ? data?.extrasToFix || []
    : docs.filter(d => !BUILTIN_DOCS.includes(d.key) && (!noFood || !d.foodOnly)).map(d => d.key);
  const extras = extraKeys.map(key => {
    const rule = docs.find(d => d.key === key) || {};
    const had = onFile.find(d => d.key === key) || {};
    return { key, label: rule.label || had.label || key, askNumber: !!rule.askNumber, numberLabel: rule.numberLabel, askExpiry: !!rule.askExpiry, number: had.number, expiry: had.expiry, image: had.image, reason: explicit ? had.rejectionReason || '' : '' };
  });
  const accepted = ALL.filter(g => !toFix.includes(g) && checks[g]?.status === 'approved');
  const names = [...toFix.map(g => LABEL[g]), ...extras.filter(() => explicit).map(d => d.label)];
  const reasons = Object.fromEntries(toFix.map(g => [g, explicit ? checks[g]?.reason || '' : '']));
  const name = data?.restaurantName;
  const initial = { ...Object.fromEntries(TEXT.map(k => [k, v[k] ?? ''])), gstRegistered: Boolean(v.gstRegistered) };
  const photoLinks = { panImage: v.panImage || '', gstImage: v.gstImage || '', fssaiImage: v.fssaiImage || '' };
  const title = explicit ? `Fix your ${join(names)}` : 'Fix Your Documents';

  const submit = async ({ text, photos }) => {
    if (grocery) {
      // New photos first (a failed upload stops here), then the application with just what the form holds.
      const kinds = { panImage: 'pan', gstImage: 'gst', fssaiImage: 'fssai' };
      const urls = {};
      for (const [field, asset] of Object.entries(photos)) urls[field] = await uploadFile(token, kinds[field] || 'documents', asset); // an added document is private too
      const body = { ...text, ...urls };
      Object.keys(body).forEach(k => body[k] === '' && delete body[k]);
      await submitApplication(token, body);
    } else {
      const fd = new FormData();
      Object.entries(text).forEach(([k, val]) => { if (val !== '' && val !== null && val !== undefined) fd.append(k, String(val)); });
      Object.entries(photos).forEach(([k, a]) => fd.append(k, { uri: a.uri, name: a.fileName || `${k}.jpg`, type: a.type || 'image/jpeg' }));
      await sendApplicantDocuments(token, fd);
    }
    onSent(name);
  };

  return (
    <KeyboardAvoidingView style={[s.screen, { paddingBottom: kb ? kb + 24 : 0 }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />
      <View style={{ paddingTop: insets.top + 12, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center' }}>
        <TouchableOpacity onPress={onBack} hitSlop={12} style={{ padding: 8 }} accessibilityRole="button" accessibilityLabel="Back">
          <ArrowLeft color={colors.text} size={22} />
        </TouchableOpacity>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold, marginLeft: 6 }}>Application Update</AppText>
      </View>

      {state === 'loading' && <ActivityIndicator color={colors.primary} style={{ marginTop: 60 }} />}

      {state === 'error' && (
        <View style={{ alignItems: 'center', padding: 28, gap: 8 }}>
          <WifiOff color={colors.textMuted} size={34} />
          <AppText style={{ color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 6 }}>Could not open your application.</AppText>
          <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, textAlign: 'center' }}>{error}</AppText>
          <TouchableOpacity onPress={() => { setState('loading'); load(); }} activeOpacity={0.85} accessibilityRole="button"
            style={{ minHeight: 40, paddingHorizontal: 22, borderRadius: radius.pill, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 8 }}>
            <AppText style={{ color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold }}>Try again</AppText>
          </TouchableOpacity>
        </View>
      )}

      {state === 'ready' && (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.pad, { paddingTop: 16, paddingBottom: 48 }]} showsVerticalScrollIndicator={false}>
          <AppText style={s.title}>{title}</AppText>
          <AppText style={s.sub}>
            {explicit
              ? `Your ${noun} application was not approved because of the ${join(names)}. Send only ${names.length > 1 ? 'those' : 'this'} again; your other documents are fine. You can sign in as soon as it is approved.`
              : `Your ${noun} application was not approved. Correct what is wrong and send it again. You can sign in as soon as it is approved.`}
          </AppText>
          {!!name && <AppText style={{ color: colors.text, fontSize: fs.body, fontWeight: fw.semibold, marginTop: 10 }}>{name}</AppText>}

          {!explicit && (
            <View style={{ flexDirection: 'row', gap: 10, borderRadius: radius.md, padding: 14, marginTop: 14, backgroundColor: colors.dangerLight }}>
              <CircleAlert color={colors.danger} size={20} />
              <View style={{ flex: 1 }}>
                <AppText style={{ color: colors.danger, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>Why it was not approved</AppText>
                <AppText style={{ color: colors.danger, fontSize: fs.body, fontWeight: fw.semibold, marginTop: 3, lineHeight: lh.body }}>{data?.rejectionReason || 'The admin did not approve your documents.'}</AppText>
              </View>
            </View>
          )}

          {accepted.length > 0 && (
            <View style={{ flexDirection: 'row', gap: 10, borderRadius: radius.md, padding: 14, marginTop: 14, backgroundColor: colors.successLight }}>
              <CheckCircle2 color={colors.success} size={20} />
              <View style={{ flex: 1 }}>
                <AppText style={{ color: colors.success, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>Approved by the admin</AppText>
                <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3, lineHeight: lh.secondary }}>{`${join(accepted.map(g => LABEL[g]))} ${accepted.length > 1 ? 'are' : 'is'} fine. You do not need to send ${accepted.length > 1 ? 'them' : 'it'} again.`}</AppText>
              </View>
            </View>
          )}

          <DocumentsForm
            noun={noun}
            isQc={grocery}
            initial={initial}
            photoLinks={photoLinks}
            groups={toFix}
            reasons={reasons}
            extras={extras}
            submitLabel={explicit ? `Send ${join(names)} again` : 'Send documents again'}
            onSubmit={submit}
            fine="Photos are stored privately. Only the admin can see them."
          />
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}
